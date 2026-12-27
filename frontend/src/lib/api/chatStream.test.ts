import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatStream, startChatStream } from './chatStream'
import { apiFetch } from './client'
import { sendSteeringMessage } from './steering'

vi.mock('./client', async (importOriginal) => ({
  ...await importOriginal<typeof import('./client')>(),
  apiFetch: vi.fn(),
}))

describe('chat stream completion', () => {
  afterEach(() => vi.resetAllMocks())

  it('named companion callbacks preserve run identity and route attention events', async () => {
    const question = { request_id: 'q1', question: 'Which file?', kind: 'answer' }
    const approval = { ticket_id: 'approval-1' }
    vi.mocked(apiFetch).mockResolvedValueOnce(new Response(
      'event: approval_required\ndata: ' + JSON.stringify(approval) + '\n\n'
      + 'event: user_input_required\ndata: ' + JSON.stringify(question) + '\n\n'
      + 'event: done\ndata: {"status":"complete","conversation_id":"companion-chat"}\n\n',
    ))
    const onDone = vi.fn(), onQuestion = vi.fn(), onApproval = vi.fn()
    startChatStream({ message: 'Help', conversationId: 'companion-chat', attachments: [], runId: 'companion-run' }, {
      onToken: vi.fn(), onToolStart: vi.fn(), onToolEnd: vi.fn(), onDone, onError: vi.fn(),
      onUserInputRequired: onQuestion, onApprovalRequired: onApproval,
    })
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(onQuestion).toHaveBeenCalledWith(question)
    expect(onApproval).toHaveBeenCalledWith(approval)
    expect(JSON.parse(String(vi.mocked(apiFetch).mock.calls[0][1]?.body))).toMatchObject({
      message: 'Help', conversation_id: 'companion-chat', run_id: 'companion-run', attachments: [],
    })
  })

  it('accepts only structured input requests and binds replies to the matching question', async () => {
    const request = { request_id: 'question-1', question: 'Which folder?', kind: 'answer' }
    const events = [request, { ...request, kind: 'approve' }, { ...request, request_id: '' }, { ...request, question: 17 }]
    vi.mocked(apiFetch).mockResolvedValueOnce(new Response(
      events.map((item) => 'event: user_input_required\ndata: ' + JSON.stringify(item) + '\n\n').join('')
        + 'event: done\ndata: {"status":"complete"}\n\n',
    ))
    const onDone = vi.fn()
    const onQuestion = vi.fn()
    const args: Parameters<typeof chatStream> = ['Work', null, [], vi.fn(), vi.fn(), vi.fn(), onDone, vi.fn()]
    args[31] = onQuestion
    chatStream(...args)
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(onQuestion.mock.calls).toEqual([[request]])
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({}))
    await sendSteeringMessage('r1', 'm1', 'Documents', [], request.request_id)
    await sendSteeringMessage('r1', 'm2', 'Be concise', [])
    const body = (index: number) => JSON.parse(String(vi.mocked(apiFetch).mock.calls[index][1]?.body))
    expect(body(1)).toMatchObject({ run_id: 'r1', message: 'Documents', input_request_id: 'question-1' })
    expect(body(2)).not.toHaveProperty('input_request_id')
  })

  it('delivers preview text while the response stream is still open', async () => {
    let source!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({
      start(controller) { source = controller },
    })
    vi.mocked(apiFetch).mockResolvedValue(new Response(body))
    const onDone = vi.fn()
    const onPreview = vi.fn()
    const args: Parameters<typeof chatStream> = [
      'Explain', null, [], vi.fn(), vi.fn(), vi.fn(), onDone, vi.fn(),
    ]
    args[28] = onPreview
    chatStream(...args)
    source.enqueue(new TextEncoder().encode('event: response_preview\ndata: {"content":"Live explanation"}\n\n'))
    await vi.waitFor(() => expect(onPreview).toHaveBeenCalledWith({ content: 'Live explanation' }))
    expect(onDone).not.toHaveBeenCalled()
    source.enqueue(new TextEncoder().encode('event: done\ndata: {"status":"complete"}\n\n'))
    source.close()
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled())
  })

  it('includes the selected folder in a new chat request', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response('event: done\ndata: {"status":"complete"}\n\n'))
    const onDone = vi.fn()
    chatStream('Hello', null, [], vi.fn(), vi.fn(), vi.fn(), onDone, vi.fn(),
      undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, 'C:\\Projects\\demo')
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(JSON.parse(String(vi.mocked(apiFetch).mock.calls[0][1]?.body))).toEqual({
      message: 'Hello', conversation_id: null, attachments: [], workspace_dir: 'C:\\Projects\\demo',
    })
  })

  it('delivers previews and playbook events together across UTF-8 chunk boundaries', async () => {
    let source!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({ start(controller) { source = controller } })
    vi.mocked(apiFetch).mockResolvedValue(new Response(body))
    const onDone = vi.fn()
    const onPreview = vi.fn()
    const onPlaybook = vi.fn()
    const args: Parameters<typeof chatStream> = [
      'Run the report', 'chat-a', [], vi.fn(), vi.fn(), vi.fn(), onDone, vi.fn(),
    ]
    args[28] = onPreview
    args[29] = { id: 'selected-book' }
    args[30] = onPlaybook
    chatStream(...args)
    const bytes = new TextEncoder().encode(
      'event: response_preview\ndata: {"content":"Résumé"}\n\n'
      + 'event: playbook_start\ndata: {"playbook_id":"selected-book","name":"Report","match":"semantic"}\n\n'
      + 'event: playbook_complete\ndata: {"playbook_id":"selected-book","status":"cancelled","healed_steps":[]}\n\n'
      + 'event: done\ndata: {"status":"complete"}\n\n',
    )
    const boundary = bytes.indexOf(0xc3) + 1
    source.enqueue(bytes.slice(0, boundary))
    source.enqueue(bytes.slice(boundary))
    source.close()
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(onPreview).toHaveBeenCalledWith({ content: 'Résumé' })
    expect(onPlaybook.mock.calls.map(([event]) => event.type)).toEqual(['start', 'complete'])
    expect(onPlaybook).toHaveBeenCalledWith(expect.objectContaining({ type: 'start', match: 'semantic' }))
    expect(onPlaybook).toHaveBeenCalledWith(expect.objectContaining({ type: 'complete', status: 'cancelled' }))
  })

  it('includes an explicit playbook ID and parameters in a replay chat request', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response('event: done\ndata: {"status":"complete"}\n\n'))
    const onDone = vi.fn()
    const args: Parameters<typeof chatStream> = [
      'Generate the report', 'chat-a', [], vi.fn(), vi.fn(), vi.fn(), onDone, vi.fn(),
    ]
    args[29] = { id: 'selected-book', parameters: { report_date: '2026-11-12' } }
    chatStream(...args)
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(JSON.parse(String(vi.mocked(apiFetch).mock.calls[0][1]?.body))).toMatchObject({
      message: 'Generate the report', conversation_id: 'chat-a',
      playbook_id: 'selected-book', playbook_parameters: { report_date: '2026-11-12' },
    })
  })

  it.each([false, true])('requires a terminal event to report success (completed: %s)', async (completed) => {
    const token = 'event: token\ndata: {"content":"Partial answer"}\n\n'
    const done = 'event: done\ndata: {"conversation_id":"chat-a","status":"complete"}\n\n'
    const started = 'event: turn_started\ndata: {"run_id":"run-a","conversation_id":"chat-a"}\n\n'
    const applied = 'event: steering_applied\ndata: {"message_id":"steer-a","message":"Use a table","reset_response":true}\n\n'
    vi.mocked(apiFetch).mockResolvedValue(new Response(started + applied + token + (completed ? done : '')))
    const onToken = vi.fn()
    const onDone = vi.fn()
    const onError = vi.fn()
    const onStarted = vi.fn()
    const onApplied = vi.fn()
    chatStream('Hello', 'chat-a', [], onToken, vi.fn(), vi.fn(), onDone, onError,
      undefined, undefined, undefined,
      undefined, undefined, undefined,
      undefined, undefined, undefined, undefined,
      undefined, undefined,
      undefined, undefined, undefined,
      onStarted, onApplied)
    await vi.waitFor(() => expect(onDone.mock.calls.length + onError.mock.calls.length).toBe(1))
    expect(onToken).toHaveBeenCalledWith('Partial answer')
    expect(onStarted).toHaveBeenCalledWith({ run_id: 'run-a', conversation_id: 'chat-a' })
    expect(onApplied).toHaveBeenCalledWith({ message_id: 'steer-a', message: 'Use a table', reset_response: true })
    if (completed) {
      expect(onDone).toHaveBeenCalledWith({ conversation_id: 'chat-a', status: 'complete' })
      expect(onError).not.toHaveBeenCalled()
    } else {
      expect(onDone).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ code: 'stream_interrupted' }))
    }
  })
})

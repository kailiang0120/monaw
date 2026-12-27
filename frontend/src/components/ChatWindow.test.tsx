import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ChatWindow } from './ChatWindow'
import type { Message } from '../hooks/useChat'

class ControlledResizeObserver implements ResizeObserver {
  static contentObserver: ControlledResizeObserver | null = null
  static viewportObserver: ControlledResizeObserver | null = null
  readonly callback: ResizeObserverCallback

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
  }

  observe(target: Element) {
    if (target.classList.contains('chat-column')) ControlledResizeObserver.contentObserver = this
    if (target.getAttribute('aria-label') === 'Chat transcript') ControlledResizeObserver.viewportObserver = this
  }

  unobserve() {}
  disconnect() {
    if (ControlledResizeObserver.contentObserver === this) ControlledResizeObserver.contentObserver = null
    if (ControlledResizeObserver.viewportObserver === this) ControlledResizeObserver.viewportObserver = null
  }

  trigger() {
    this.callback([], this)
  }
}

function makeMessages(count: number): Message[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `message-${index}`,
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `Transcript message ${index}`,
  }))
}

describe('ChatWindow', () => {
  it('folds long prompts and replies only in previous turns', async () => {
    const messages: Message[] = [
      { id: 'old-user', role: 'user', content: 'Old prompt. '.repeat(200) },
      { id: 'old-assistant', role: 'assistant', content: 'Old explanation. '.repeat(200) },
      { id: 'latest-user', role: 'user', content: 'Current prompt. '.repeat(200) },
      { id: 'latest-assistant', role: 'assistant', content: 'Current answer. '.repeat(200), streaming: true },
    ]
    const { container } = render(<ChatWindow messages={messages} />)
    const folds = container.querySelectorAll('details')
    expect(folds).toHaveLength(2)
    expect(folds[0]).not.toHaveAttribute('open')
    expect(folds[1]).not.toHaveAttribute('open')
    fireEvent.click(screen.getAllByText('Show full message')[0])
    await waitFor(() => expect(folds[0]).toHaveAttribute('open'))
    await waitFor(() => expect(screen.getByText('Show less')).toBeInTheDocument())
    fireEvent.click(screen.getByText('Show less'))
    await waitFor(() => expect(folds[0]).not.toHaveAttribute('open'))
  })

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('renders the welcome hero on empty conversations', () => {
    render(<ChatWindow messages={[]} agentName="Monaw" />)
    expect(screen.getByRole('heading', { name: 'What can I help you with?' })).toBeInTheDocument()
    expect(screen.getByText('Monaw is ready.')).toBeInTheDocument()
  })

  it('renders short conversations without virtualization', () => {
    render(<ChatWindow messages={makeMessages(6)} />)

    expect(screen.getByText('Transcript message 0')).toBeInTheDocument()
    expect(screen.getByText('Transcript message 5')).toBeInTheDocument()
  })

  it('follows a newly mounted transcript through approval and composer resizing without moving focus', () => {
    const frames: FrameRequestCallback[] = []
    const flushFrames = () => act(() => frames.splice(0).forEach((frame) => frame(0)))
    vi.stubGlobal('ResizeObserver', ControlledResizeObserver)
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => frames.push(callback))
    const chat = (messages: Message[]) => (
      <>
        <ChatWindow messages={messages} />
        <textarea aria-label="Composer" />
      </>
    )
    const { rerender } = render(chat([]))
    flushFrames()
    const composer = screen.getByLabelText('Composer')
    composer.focus()
    const user: Message = { id: 'u', role: 'user', content: 'Write a file' }
    const reply: Message = { id: 'r', role: 'assistant', content: '', streaming: true }
    rerender(chat([user, reply]))
    const transcript = screen.getByLabelText('Chat transcript')
    Object.defineProperties(transcript, {
      clientHeight: { configurable: true, value: 400 },
      scrollHeight: { configurable: true, value: 400 },
    })
    flushFrames()
    const pending: Message = { ...reply, approvals: [
      { ticket_id: 't', type: 'required', action: 'Write file', reason: 'File change' },
    ] }
    rerender(chat([user, pending]))
    Object.defineProperty(transcript, 'scrollHeight', { value: 650 })
    act(() => ControlledResizeObserver.contentObserver?.trigger())
    flushFrames()
    expect(transcript.scrollTop).toBe(650)

    transcript.scrollTop = 250 // settled at the browser's scroll limit
    fireEvent.scroll(transcript)
    Object.defineProperty(transcript, 'clientHeight', { value: 300 })
    act(() => ControlledResizeObserver.viewportObserver?.trigger())
    flushFrames()
    expect(transcript.scrollTop).toBe(650)
    expect(composer).toHaveFocus()
    rerender(chat([]))
    expect(ControlledResizeObserver.contentObserver).toBeNull()
    expect(ControlledResizeObserver.viewportObserver).toBeNull()
  })

  it('offers a pending approval jump without scrolling the reader away from history', () => {
    vi.stubGlobal('ResizeObserver', ControlledResizeObserver)
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }))
    const reply: Message = { id: 'r', role: 'assistant', content: '', streaming: true }
    const { rerender } = render(<ChatWindow messages={[...makeMessages(5), reply]} />)
    const transcript = screen.getByLabelText('Chat transcript')
    Object.defineProperties(transcript, {
      clientHeight: { configurable: true, value: 300 },
      scrollHeight: { configurable: true, value: 1000 },
      scrollTop: { configurable: true, value: 150, writable: true },
    })
    fireEvent.scroll(transcript)
    rerender(<ChatWindow messages={[...makeMessages(5), { ...reply, approvals: [
      { ticket_id: 't', type: 'required', action: 'Write file', reason: 'File change' },
    ] }]} />)
    Object.defineProperty(transcript, 'scrollHeight', { value: 1200 })
    act(() => ControlledResizeObserver.contentObserver?.trigger())
    expect(transcript.scrollTop).toBe(150)
    fireEvent.click(screen.getByRole('button', { name: 'Review pending approval' }))
    expect(transcript.scrollTop).toBe(1200)
  })

  it('follows content growth only while the transcript is near the bottom', () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('ResizeObserver', ControlledResizeObserver)
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback)
      return frames.length
    })
    const initialMessages: Message[] = [
      { id: 'user-1', role: 'user', content: 'Question' },
      { id: 'assistant-1', role: 'assistant', content: 'First', streaming: true },
    ]
    const { rerender } = render(<ChatWindow messages={initialMessages} />)
    const transcript = screen.getByLabelText('Chat transcript')
    Object.defineProperties(transcript, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 1000, writable: true },
      scrollTop: { configurable: true, value: 800, writable: true },
    })
    fireEvent.scroll(transcript)

    const nextMessages = [...initialMessages]
    nextMessages[1] = { ...initialMessages[1], content: 'First answer token arrived.' }
    rerender(<ChatWindow messages={nextMessages} />)
    Object.defineProperty(transcript, 'scrollHeight', { configurable: true, value: 1200, writable: true })
    act(() => ControlledResizeObserver.contentObserver?.trigger())
    act(() => frames.splice(0).forEach((frame) => frame(0)))

    expect(transcript.scrollTop).toBe(1200)
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()

    Object.defineProperty(transcript, 'scrollTop', { configurable: true, value: 500, writable: true })
    fireEvent.scroll(transcript)
    const moreMessages = [...nextMessages]
    moreMessages[1] = { ...nextMessages[1], content: 'The answer continues growing.' }
    rerender(<ChatWindow messages={moreMessages} />)
    Object.defineProperty(transcript, 'scrollHeight', { configurable: true, value: 1500, writable: true })
    act(() => ControlledResizeObserver.contentObserver?.trigger())
    act(() => frames.splice(0).forEach((frame) => frame(0)))

    expect(transcript.scrollTop).toBe(500)
  })

  it('returns to following after the reader submits a new prompt', () => {
    const frames: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback)
      return frames.length
    })
    const initialMessages: Message[] = [
      { id: 'old-user', role: 'user', content: 'Earlier question' },
      { id: 'old-assistant', role: 'assistant', content: 'Earlier answer' },
    ]
    const { rerender } = render(<ChatWindow messages={initialMessages} />)
    const transcript = screen.getByLabelText('Chat transcript')
    Object.defineProperties(transcript, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 1000, writable: true },
      scrollTop: { configurable: true, value: 400, writable: true },
    })
    fireEvent.scroll(transcript)

    rerender(
      <ChatWindow
        messages={[
          ...initialMessages,
          { id: 'new-user', role: 'user', content: 'New question' },
          { id: 'new-assistant', role: 'assistant', content: '', streaming: true },
        ]}
      />,
    )
    Object.defineProperty(transcript, 'scrollHeight', { configurable: true, value: 1400, writable: true })
    act(() => frames.splice(0).forEach((frame) => frame(0)))

    expect(transcript.scrollTop).toBe(1400)
  })

  it('starts a selected conversation at its latest message after a prior scroll-up', () => {
    const frames: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback)
      return frames.length
    })
    const { rerender } = render(
      <ChatWindow
        conversationId="conversation-a"
        messages={[{ id: 'a-1', role: 'assistant', content: 'Earlier message' }]}
      />,
    )
    const transcript = screen.getByLabelText('Chat transcript')
    Object.defineProperties(transcript, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 1000, writable: true },
      scrollTop: { configurable: true, value: 300, writable: true },
    })
    fireEvent.scroll(transcript)

    rerender(
      <ChatWindow
        conversationId="conversation-b"
        messages={[{ id: 'b-1', role: 'assistant', content: 'Latest message' }]}
      />,
    )
    Object.defineProperty(transcript, 'scrollHeight', { configurable: true, value: 1400, writable: true })
    act(() => frames.splice(0).forEach((frame) => frame(0)))

    expect(transcript.scrollTop).toBe(1400)
  })

  it('virtualizes long conversations and updates the rendered window on scroll', async () => {
    render(<ChatWindow messages={makeMessages(80)} />)

    const transcript = screen.getByLabelText('Chat transcript')
    Object.defineProperty(transcript, 'clientHeight', { configurable: true, value: 480 })

    expect(screen.getByText('Transcript message 0')).toBeInTheDocument()
    expect(screen.queryByText('Transcript message 79')).not.toBeInTheDocument()

    await waitFor(() => expect(screen.getByLabelText('Conversation messages')).toBeInTheDocument())
    Object.defineProperty(transcript, 'scrollTop', { configurable: true, value: 7_000, writable: true })
    fireEvent.scroll(transcript)

    await waitFor(() => {
      expect(screen.queryByText('Transcript message 0')).not.toBeInTheDocument()
      expect(screen.getByText('Transcript message 54')).toBeInTheDocument()
    })
  })

  it('shows Jump to latest when scrolled up, scrolls cleanly on click, and restores focus', () => {
    render(<ChatWindow messages={makeMessages(6)} />)
    const transcript = screen.getByLabelText('Chat transcript')
    const scrollTo = vi.fn(({ top }: ScrollToOptions) => {
      if (typeof top === 'number') transcript.scrollTop = top
    })
    Object.defineProperties(transcript, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 1000, writable: true },
      scrollTop: { configurable: true, value: 200, writable: true },
      scrollTo: { configurable: true, value: scrollTo },
    })

    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument()

    fireEvent.scroll(transcript)
    const jumpBtn = screen.getByRole('button', { name: 'Jump to latest' })
    jumpBtn.focus()
    expect(jumpBtn).toHaveFocus()

    fireEvent.click(jumpBtn)
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'smooth' })
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument()
    expect(transcript).toHaveFocus()
  })

  it('restores focus and uses instant scroll under reduced motion when Jump to latest hides', () => {
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }))
    render(<ChatWindow messages={makeMessages(6)} />)
    const transcript = screen.getByLabelText('Chat transcript')
    const scrollTo = vi.fn()
    Object.defineProperties(transcript, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 1000, writable: true },
      scrollTop: { configurable: true, value: 100, writable: true },
      scrollTo: { configurable: true, value: scrollTo },
    })

    fireEvent.scroll(transcript)
    const jumpBtn = screen.getByRole('button', { name: 'Jump to latest' })
    jumpBtn.focus()
    expect(jumpBtn).toHaveFocus()

    // Scrolling back near the bottom hides the control and returns focus to the transcript scroller.
    transcript.scrollTop = 760
    fireEvent.scroll(transcript)
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument()
    expect(transcript).toHaveFocus()

    // Scrolling up again and clicking under prefers-reduced-motion sets scrollTop directly.
    transcript.scrollTop = 100
    fireEvent.scroll(transcript)
    fireEvent.click(screen.getByRole('button', { name: 'Jump to latest' }))
    expect(scrollTo).not.toHaveBeenCalled()
    expect(transcript.scrollTop).toBe(1000)
  })
})

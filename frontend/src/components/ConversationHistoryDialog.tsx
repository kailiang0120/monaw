import { useEffect, useRef, useState } from 'react'
import { Icon } from './ui/Icon'
import { fetchConversations } from '../lib/api/conversations'
import type { Conversation } from '../lib/api/types'

const PAGE_SIZE = 50

interface Props {
  onClose: () => void
  onSelect: (conversation: Conversation) => void
}

/** Search and reopen any saved chat without expanding the main sidebar. */
export function ConversationHistoryDialog({ onClose, onSelect }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const requestRef = useRef<AbortController | null>(null)
  const generation = useRef(0)
  const [query, setQuery] = useState('')
  const [chats, setChats] = useState<Conversation[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const load = async (search: string, after?: Conversation) => {
    requestRef.current?.abort()
    const controller = new AbortController()
    requestRef.current = controller
    const request = ++generation.current
    setLoading(true)
    setError('')
    try {
      const page = await fetchConversations(PAGE_SIZE + 1, 0, {
        search,
        beforeUpdatedAt: after?.updated_at ?? after?.created_at,
        beforeId: after?.id,
        signal: controller.signal,
      })
      if (controller.signal.aborted || request !== generation.current) return
      setChats((current) => {
        const merged = new Map((after ? current : []).map((chat) => [chat.id, chat]))
        for (const chat of page.slice(0, PAGE_SIZE)) merged.set(chat.id, chat)
        return [...merged.values()]
      })
      setHasMore(page.length > PAGE_SIZE)
    } catch (caught) {
      if (!controller.signal.aborted && request === generation.current) {
        setError(caught instanceof Error ? caught.message : 'Could not load chat history.')
      }
    } finally {
      if (!controller.signal.aborted && request === generation.current) setLoading(false)
    }
  }

  useEffect(() => {
    if (!dialogRef.current?.open) dialogRef.current?.showModal()
    searchRef.current?.focus({ preventScroll: true })
    return () => requestRef.current?.abort()
  }, [])

  useEffect(() => {
    requestRef.current?.abort()
    generation.current += 1
    setChats([])
    setHasMore(false)
    const timer = window.setTimeout(() => void load(query), query ? 200 : 0)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query])

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      onClick={(event) => {
        if ('closedBy' in HTMLDialogElement.prototype) return
        const dialog = dialogRef.current
        if (!dialog || event.target !== dialog) return
        const rect = dialog.getBoundingClientRect()
        const insideContent = (
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width
        )
        if (!insideContent) dialog.close()
      }}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="chat-history-title"
      className="settings-shell st-dialog-backdrop dialog-surface"
      style={{ margin: 'auto', width: 'min(36rem, 90vw)', padding: 'var(--space-4)' }}
    >
      <div className="ui-mb-3 ui-flex ui-center ui-justify-between">
        <h2 id="chat-history-title" className="st-title">Chat history</h2>
        <button type="button" aria-label="Close chat history" className="st-btn st-btn-icon" onClick={() => dialogRef.current?.close()}>
          <Icon name="close" size={16} />
        </button>
      </div>
      <label htmlFor="chat-history-search" className="sr-only">Search all chats</label>
      <input
        ref={searchRef}
        id="chat-history-search"
        type="search"
        value={query}
        maxLength={200}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search chats, messages, or folders"
        className="st-input ui-mb-3 ui-w-full"
      />
      <ul className="st-scroll ui-stack-1 ui-p-0" style={{ maxHeight: '55vh', listStyle: 'none' }} aria-busy={loading}>
        {chats.map((chat) => (
          <li key={chat.id}>
            <button
              type="button"
              className="st-nav-item ui-w-full"
              style={{ height: 'auto', padding: 'var(--space-2) var(--space-3)' }}
              onClick={() => { onSelect(chat); dialogRef.current?.close() }}
            >
              <span className="ui-min-w-0 ui-flex-1">
                <span className="ui-block ui-truncate ui-text-control ui-ink">{chat.title}</span>
                <span className="st-hint ui-block ui-truncate">
                  {new Date(chat.updated_at ?? chat.created_at).toLocaleDateString()}
                  {chat.workspace_is_default
                    ? ' · Default workspace'
                    : chat.workspace_dir ? ` · ${chat.workspace_dir}` : ''}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="ui-py-2 ui-text-control ui-danger-text">{error}</p>}
      {!loading && !error && chats.length === 0 && <p className="st-desc ui-py-3">No chats found.</p>}
      {(hasMore || error) && (
        <button
          type="button"
          className="st-btn st-btn-ghost ui-mt-2 ui-w-full"
          disabled={loading}
          onClick={() => void load(query, chats[chats.length - 1])}
        >
          {loading ? 'Loading…' : error ? 'Retry' : 'Load older chats'}
        </button>
      )}
    </dialog>
  )
}

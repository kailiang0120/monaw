import { apiFetch, BASE, JSON_HEADERS, throwApiError } from './client'
import type { ContextUsage, Conversation, ConversationWorkspace, MessagesResponse, SavedMessage } from './types'

/** Search all saved chats, optionally continuing from an activity cursor. */
export async function fetchConversations(
  limit = 100,
  offset = 0,
  options: { search?: string; beforeUpdatedAt?: string; beforeId?: string; signal?: AbortSignal } = {},
): Promise<Conversation[]> {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) })
  if (options.search) params.set('search', options.search)
  if (options.beforeUpdatedAt && options.beforeId) {
    params.set('before_updated_at', options.beforeUpdatedAt)
    params.set('before_id', options.beforeId)
  }
  const res = await apiFetch(`${BASE}/api/conversations?${params}`, { signal: options.signal })
  if (!res.ok) throw new Error('Failed to fetch conversations')
  return res.json()
}

export async function createConversation(title?: string, workspaceDir = ''): Promise<Conversation> {
  const res = await apiFetch(`${BASE}/api/conversations`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ title: title ?? 'New Conversation', workspace_dir: workspaceDir }),
  })
  if (!res.ok) throw new Error('Failed to create conversation')
  return res.json()
}

export async function deleteConversation(id: string): Promise<void> {
  const res = await apiFetch(`${BASE}/api/conversations/${encodeURIComponent(id)}?discard_stopped_runs=true`, { method: 'DELETE' })
  if (!res.ok && res.status !== 404) return throwApiError(res, 'Failed to delete conversation')
}

export async function renameConversation(id: string, title: string): Promise<Conversation> {
  const res = await apiFetch(`${BASE}/api/conversations/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({ title }),
  })
  if (!res.ok) return throwApiError(res, 'Failed to rename conversation')
  return res.json()
}

export async function setConversationWorkspace(id: string, workspaceDir: string): Promise<Conversation> {
  const res = await apiFetch(`${BASE}/api/conversations/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({ workspace_dir: workspaceDir }),
  })
  if (!res.ok) return throwApiError(res, 'Could not change the working folder')
  return res.json()
}

export async function validateConversationWorkspace(workspaceDir: string): Promise<ConversationWorkspace> {
  const res = await apiFetch(`${BASE}/api/conversations/workspace-validation`, {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ workspace_dir: workspaceDir }),
  })
  if (!res.ok) return throwApiError(res, 'Could not use the working folder')
  return res.json()
}

export interface WorkspaceFile {
  path: string
  folder: boolean
}

/** Names only: the file contents are never read here. */
export async function searchWorkspaceFiles(
  workspaceDir: string, query: string, signal?: AbortSignal,
): Promise<{ files: WorkspaceFile[]; complete: boolean }> {
  const res = await apiFetch(`${BASE}/api/conversations/workspace-files`, {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ workspace_dir: workspaceDir, query }), signal,
  })
  if (!res.ok) return throwApiError(res, 'Could not list the files in this folder')
  return res.json()
}

export async function fetchContextUsage(conversationId: string, signal?: AbortSignal): Promise<ContextUsage> {
  const res = await apiFetch(
    `${BASE}/api/conversations/${encodeURIComponent(conversationId)}/context-usage`,
    { signal },
  )
  if (!res.ok) throw new Error('Failed to fetch context usage')
  return res.json()
}

export async function fetchMessages(
  conversationId: string,
  limit = 50,
  beforeId?: number,
  signal?: AbortSignal,
): Promise<MessagesResponse> {
  const params = new URLSearchParams({ limit: String(limit) })
  if (beforeId !== undefined) params.set('before_id', String(beforeId))
  params.set('tool_call_mode', 'summary')
  const res = await apiFetch(
    `${BASE}/api/conversations/${encodeURIComponent(conversationId)}/messages?${params}`,
    { signal },
  )
  if (!res.ok) throw new Error('Failed to fetch messages')
  return res.json()
}

export async function fetchMessageToolCalls(
  messageId: number,
  signal?: AbortSignal,
): Promise<SavedMessage['tool_calls']> {
  const params = new URLSearchParams({
    limit: '100',
    offset: '0',
    tool_payload_limit: '20000',
  })
  const res = await apiFetch(
    `${BASE}/api/messages/${encodeURIComponent(String(messageId))}/tool-calls?${params}`,
    { signal },
  )
  if (!res.ok) throw new Error('Failed to fetch message tool calls')
  return res.json()
}

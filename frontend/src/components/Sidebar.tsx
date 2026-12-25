import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ConversationHistoryDialog } from './ConversationHistoryDialog'
import { Icon, Spinner } from './ui/Icon'
import type { Conversation, ScheduledTask } from '../lib/api/types'
import { useInlineRename } from '../hooks/useInlineRename'
import { ScheduledTasksList } from './scheduling/ScheduledTasksList'
import { ItemFeedback } from './ui/ItemFeedback'
import type { ItemActionFeedback } from '../hooks/useItemActions'

type ThemeMode = 'dark' | 'light'

interface Props {
  conversations: Conversation[]
  activeId: string | null
  collapsed: boolean
  onToggleCollapsed: () => void
  onNewChat: (workspaceDir?: string) => void
  onSelect: (id: string) => void
  onDiscoverConversation?: (conversation: Conversation) => void
  onDelete: (id: string) => void
  onRename?: (id: string, title: string) => void | Promise<boolean>
  onRefreshConversation?: (id: string) => void
  onOpenSettings: () => void
  scheduledTasks: ScheduledTask[]
  actionFeedback?: Record<string, ItemActionFeedback>
  onOpenScheduledTaskCreate: () => void
  onOpenScheduledTaskEdit: (id: string) => void
  onSelectScheduledRun: (conversationId: string) => void
  onToggleScheduledTaskEnabled: (id: string, enabled: boolean) => void
  onDeleteScheduledTask: (id: string) => void
  onRunScheduledTask: (id: string) => void
  theme: ThemeMode
  onToggleTheme: () => void
}

function groupByDate(conversations: Conversation[]) {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)

  const groups: Record<string, Conversation[]> = {
    Today: [],
    Yesterday: [],
    Earlier: [],
  }

  for (const c of conversations) {
    const d = new Date(c.updated_at ?? c.created_at)
    d.setHours(0, 0, 0, 0)
    if (d >= today) groups.Today.push(c)
    else if (d >= yesterday) groups.Yesterday.push(c)
    else groups.Earlier.push(c)
  }

  return groups
}

const WORKSPACE_GROUP_PREVIEW = 5
const FOLDED_WORKSPACES_KEY = 'monaw.sidebar.foldedWorkspaces'

interface WorkspaceGroup {
  dir: string
  label: string
  chats: Conversation[]
}

function workspaceLabel(dir: string): string {
  if (!dir) return 'Default workspace'
  const parts = dir.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || dir
}

function groupByWorkspace(conversations: Conversation[]): WorkspaceGroup[] {
  const groups = new Map<string, WorkspaceGroup & { latest: string }>()
  for (const c of conversations) {
    const dir = c.workspace_is_default ? '' : c.workspace_dir || ''
    const group = groups.get(dir) ?? { dir, label: workspaceLabel(dir), chats: [], latest: '' }
    group.chats.push(c)
    const activity = c.updated_at || c.created_at
    if (activity > group.latest) group.latest = activity
    groups.set(dir, group)
  }
  return [...groups.values()].sort((a, b) => b.latest.localeCompare(a.latest))
}

function loadFoldedWorkspaces(): Set<string> {
  try {
    const saved = JSON.parse(window.localStorage.getItem(FOLDED_WORKSPACES_KEY) || '[]')
    return new Set(Array.isArray(saved) ? saved.filter((item): item is string => typeof item === 'string') : [])
  } catch {
    return new Set()
  }
}

function saveFoldedWorkspaces(folded: Set<string>) {
  try {
    window.localStorage.setItem(FOLDED_WORKSPACES_KEY, JSON.stringify([...folded]))
  } catch {
    // Folding still works for this session.
  }
}

function formatTimestamp(dateStr: string): string {
  const date = new Date(dateStr)
  const now = new Date()
  const diffMs = now.getTime() - date.getTime()
  const diffMins = Math.floor(diffMs / 60_000)
  if (diffMins < 1) return 'just now'
  if (diffMins < 60) return `${diffMins}m ago`
  const diffHours = Math.floor(diffMins / 60)
  if (diffHours < 24) return `${diffHours}h ago`
  const diffDays = Math.floor(diffHours / 24)
  if (diffDays < 7) return `${diffDays}d ago`
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

export function Sidebar({
  conversations,
  activeId,
  collapsed,
  onToggleCollapsed,
  onNewChat,
  onSelect,
  onDiscoverConversation,
  onDelete,
  onRename,
  onRefreshConversation,
  onOpenSettings,
  scheduledTasks,
  actionFeedback,
  onOpenScheduledTaskCreate,
  onOpenScheduledTaskEdit,
  onSelectScheduledRun,
  onToggleScheduledTaskEnabled,
  onDeleteScheduledTask,
  onRunScheduledTask,
  theme,
  onToggleTheme,
}: Props) {
  const [historyOpen, setHistoryOpen] = useState(false)
  const collapsedPanel = useRef<HTMLDivElement>(null)
  const expandedPanel = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const hidden = collapsed ? expandedPanel.current : collapsedPanel.current
    const visible = collapsed ? collapsedPanel.current : expandedPanel.current
    const restoreFocus = hidden?.contains(document.activeElement)
    if (collapsedPanel.current) collapsedPanel.current.inert = !collapsed
    if (expandedPanel.current) expandedPanel.current.inert = collapsed
    if (restoreFocus) visible?.querySelector<HTMLButtonElement>('button')?.focus()
  }, [collapsed])

  const {
    editingKey: editingId,
    draft: editValue,
    setDraft: setEditValue,
    inputRef: editInputRef,
    start: startInlineEdit,
    commit: commitEdit,
    cancel: cancelEdit,
  } = useInlineRename<string>({
    onCommit: onRename,
  })

  const startEdit = (c: Conversation) => {
    startInlineEdit(c.id, c.title)
  }

  const rowButtons = useRef(new Map<string, HTMLButtonElement>())
  const pendingFocus = useRef<string | null>(null)
  const setRowButton = (id: string, element: HTMLButtonElement | null) => {
    if (element) rowButtons.current.set(id, element)
    else rowButtons.current.delete(id)
  }
  const focusAfterRender = (id: string) => { pendingFocus.current = id }
  useEffect(() => {
    const pending = pendingFocus.current
    if (!pending) return
    const element = rowButtons.current.get(pending)
    if (!element) return
    pendingFocus.current = null
    element.focus()
  })

  const renderConversation = (c: Conversation) => {
    const active = c.id === activeId
    const isEditing = editingId === c.id
    const feedback = actionFeedback?.[`conversation:${c.id}`]
    return (
      <div
        key={c.id}
        className={`sidebar-chat-row ${active ? 'sidebar-chat-row--active' : ''}`}
      >
        <div className="ui-flex ui-center ui-gap-2">
          {isEditing ? (
            <>
              <Icon name="chat" size={14} className="ui-shrink-0" />
              <input
                ref={editInputRef}
                value={editValue}
                disabled={Boolean(feedback?.pending)}
                aria-label={`Rename ${c.title}`}
                onChange={(e) => setEditValue(e.target.value)}
                onBlur={() => commitEdit(c.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return
                    focusAfterRender(c.id)
                    void commitEdit(c.id)
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    e.stopPropagation()
                    focusAfterRender(c.id)
                    cancelEdit()
                  }
                }}
                className="sidebar-chat-rename"
              />
            </>
          ) : (
            <button
              ref={(element) => setRowButton(c.id, element)}
              type="button"
              aria-current={active ? 'page' : undefined}
              aria-keyshortcuts={onRename ? 'F2' : undefined}
              title={onRename ? 'Double-click or press F2 to rename' : undefined}
              onClick={() => onSelect(c.id)}
              onDoubleClick={() => startEdit(c)}
              onKeyDown={(e) => {
                if (e.key === 'F2' && onRename) { e.preventDefault(); startEdit(c) }
              }}
              className="sidebar-chat-main"
            >
              {c.running
                ? <Spinner size={12} label="Running" />
                : <Icon name="chat" size={14} className="ui-shrink-0" />}
              <span className="ui-min-w-0 ui-flex-1">
                <span className="sidebar-chat-title">{c.title}</span>
                <span className="sidebar-chat-time">
                  {formatTimestamp(c.created_at)}
                </span>
              </span>
            </button>
          )}
          {!isEditing && (
            <div className="ui-flex ui-shrink-0 ui-center ui-gap-1">
              {active && onRefreshConversation && (
                <button
                  type="button"
                  onClick={() => onRefreshConversation(c.id)}
                  className="sidebar-row-action"
                  aria-label={`Refresh ${c.title}`}
                  title="Refresh chat"
                >
                  <Icon name="refresh" size={13} />
                </button>
              )}
              <button
                type="button"
                onClick={() => onDelete(c.id)}
                className="sidebar-row-action sidebar-row-action--reveal sidebar-row-action--danger"
                aria-label={`Delete ${c.title}`}
                title="Delete chat and the files uploaded to it"
                disabled={Boolean(feedback?.pending)}
              >
                <Icon name="delete" size={13} />
              </button>
            </div>
          )}
        </div>
        <ItemFeedback feedback={feedback} className="ui-mt-1" />
      </div>
    )
  }

  const groups = groupByDate(conversations)
  const workspaceGroups = groupByWorkspace(conversations)
  const [foldedWorkspaces, setFoldedWorkspaces] = useState<Set<string>>(loadFoldedWorkspaces)
  const [expandedWorkspaces, setExpandedWorkspaces] = useState<Set<string>>(new Set())
  const toggleFolded = (dir: string) => setFoldedWorkspaces((current) => {
    const next = new Set(current)
    if (!next.delete(dir)) next.add(dir)
    saveFoldedWorkspaces(next)
    return next
  })
  const toggleExpanded = (dir: string) => setExpandedWorkspaces((current) => {
    const next = new Set(current)
    if (!next.delete(dir)) next.add(dir)
    return next
  })
  const themeIcon = theme === 'light' ? 'moon' : 'sun'
  const nextThemeLabel = theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'

  return (
    <aside className={`sidebar ${collapsed ? 'sidebar--collapsed' : ''}`}>
      {/* Collapsed icon strip */}
      <div
        ref={collapsedPanel}
        className={`sidebar-panel sidebar-panel--collapsed ${collapsed ? 'sidebar-panel--visible' : 'sidebar-panel--hidden'}`}
      >
        <button
          type="button"
          onClick={onToggleCollapsed}
          className="icon-btn"
          aria-label="Scheduled tasks"
          title="Scheduled tasks"
        >
          <Icon name="clock" size={16} />
        </button>
        <button
          type="button"
          onClick={() => onNewChat()}
          className="icon-btn"
          aria-label="New chat"
          title="New chat"
          tabIndex={collapsed ? 0 : -1}
        >
          <Icon name="edit" size={16} />
        </button>
        <button type="button" onClick={() => setHistoryOpen(true)} className="icon-btn" aria-label="Search chats">
          <Icon name="search" size={16} />
        </button>
        <div className="sidebar-scroll sidebar-strip-list">
          {conversations.slice(0, 14).map((c) => {
            const active = c.id === activeId
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onSelect(c.id)}
                className={`sidebar-strip-item ${active ? 'sidebar-strip-item--active' : ''}`}
                aria-label={c.running ? `${c.title} (running)` : c.title}
                title={c.running ? `${c.title} · running` : c.title}
              >
                {c.running ? <Spinner size={12} /> : <Icon name="chat" size={16} />}
              </button>
            )
          })}
        </div>
        <div className="ui-col ui-gap-1">
          <button
            type="button"
            onClick={onToggleTheme}
            className="icon-btn"
            aria-label={nextThemeLabel}
            title={nextThemeLabel}
          >
            <Icon name={themeIcon} size={16} />
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            className="icon-btn"
            aria-label="Open settings"
            title="Open settings"
          >
            <Icon name="settings" size={16} />
          </button>
        </div>
      </div>

      {/* Expanded full sidebar */}
      <div
        ref={expandedPanel}
        className={`sidebar-panel sidebar-panel--expanded ${collapsed ? 'sidebar-panel--hidden' : 'sidebar-panel--visible'}`}
      >
        <div className="sidebar-scroll sidebar-scheduled">
          <ScheduledTasksList
            tasks={scheduledTasks}
            actionFeedback={actionFeedback}
            onCreate={onOpenScheduledTaskCreate}
            onEdit={onOpenScheduledTaskEdit}
            onSelectRun={onSelectScheduledRun}
            onToggleEnabled={onToggleScheduledTaskEnabled}
            onDelete={onDeleteScheduledTask}
            onRunNow={onRunScheduledTask}
          />
        </div>
        <div className="sidebar-top-actions">
          <button
            type="button"
            onClick={() => onNewChat()}
            className="sidebar-new-chat"
            aria-label="New chat"
            tabIndex={collapsed ? -1 : 0}
          >
            <Icon name="edit" size={16} />
            New chat
          </button>
          <button type="button" onClick={() => setHistoryOpen(true)} className="sidebar-search-btn">
            <Icon name="search" size={16} />
            Search chats
          </button>
        </div>
        <div className="sidebar-scroll sidebar-list">
          {conversations.length === 0 ? (
            <p className="sidebar-empty">
              Conversations will appear here after the first response.
            </p>
          ) : workspaceGroups.length > 1 ? (
            workspaceGroups.map((group) => {
              const folded = foldedWorkspaces.has(group.dir)
              const showAll = expandedWorkspaces.has(group.dir)
              const visible = showAll ? group.chats : group.chats.filter(
                (c, index) => index < WORKSPACE_GROUP_PREVIEW || c.id === activeId || c.running,
              )
              const hidden = group.chats.length - visible.length
              return (
                <div key={group.dir || 'default'} className="sidebar-group">
                  <div className="sidebar-ws-head">
                    <button
                      type="button"
                      onClick={() => toggleFolded(group.dir)}
                      aria-expanded={!folded}
                      title={group.dir || 'The default workspace folder'}
                      className="sidebar-ws-toggle"
                    >
                      <Icon name={folded ? 'chevron-right' : 'chevron-down'} size={13} className="ui-shrink-0" />
                      {group.chats.some((c) => c.running)
                        ? <Spinner size={11} />
                        : <Icon name="folder" size={13} className="ui-shrink-0" />}
                      <span className="ui-truncate">{group.label}</span>
                      <span className="sidebar-ws-count">{group.chats.length}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onNewChat(group.dir)}
                      className="sidebar-ws-add"
                      aria-label={`New chat in ${group.label}`}
                      title={`New chat in ${group.label}`}
                    >
                      <Icon name="add" size={14} />
                    </button>
                  </div>
                  {!folded && (
                    <div className="ui-stack-1">
                      {visible.map(renderConversation)}
                      {(hidden > 0 || showAll) && group.chats.length > WORKSPACE_GROUP_PREVIEW && (
                        <button
                          type="button"
                          onClick={() => toggleExpanded(group.dir)}
                          className="sidebar-show-more"
                        >
                          {showAll ? 'Show fewer' : `Show ${hidden} more`}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            })
          ) : (
            Object.entries(groups).map(([group, convs]) =>
              convs.length === 0 ? null : (
                <div key={group} className="sidebar-group">
                  <p className="sidebar-group-heading">{group}</p>
                  <div className="ui-stack-1">
                    {convs.map(renderConversation)}
                  </div>
                </div>
              ),
            )
          )}
        </div>

        <div className="sidebar-footer">
          <button
            type="button"
            onClick={onOpenSettings}
            className="sidebar-footer-settings"
          >
            <Icon name="settings" size={16} />
            Settings
          </button>
          <button
            type="button"
            onClick={onToggleTheme}
            className="icon-btn"
            aria-label={nextThemeLabel}
            title={nextThemeLabel}
          >
            <Icon name={themeIcon} size={16} />
          </button>
        </div>
      </div>

      {historyOpen && (
        <ConversationHistoryDialog
          onClose={() => setHistoryOpen(false)}
          onSelect={(conversation) => {
            onDiscoverConversation?.(conversation)
            onSelect(conversation.id)
          }}
        />
      )}
    </aside>
  )
}

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon, type IconName } from './ui/Icon'
import { useInlineRename } from '../hooks/useInlineRename'
import type { AgentSettings } from '../lib/api/types'
import { resolveAgentName } from '../lib/identity'
import appLogo from '../assets/Logo.png'
import type { ItemActionFeedback } from '../hooks/useItemActions'

type ApprovalMode = AgentSettings['permissions']['mode']
export type AgentStatus = 'starting' | 'ready' | 'working'

interface Props {
  startup?: boolean
  sidebarCollapsed: boolean
  onToggleSidebar: () => void
  agentName?: string
  conversationTitle?: string
  conversationId?: string | null
  onRenameConversation?: (title: string) => void | Promise<boolean>
  renameFeedback?: ItemActionFeedback
  status: AgentStatus
  approvalMode: ApprovalMode
  onOpenPermissions?: () => void
  actions?: ReactNode
}

const STATUS_LABEL: Record<AgentStatus, string> = {
  starting: 'Starting',
  ready: 'Ready',
  working: 'Working',
}

const MODE_META: Record<ApprovalMode, { label: string; hint: string; icon: IconName }> = {
  default: { label: 'Default', hint: 'Routine actions run automatically; file changes and commands ask.', icon: 'shield' },
  auto_review: { label: 'Auto Review', hint: 'AI reviews changes; uncertain actions ask you.', icon: 'shield' },
  custom: { label: 'Custom', hint: 'Custom: your permission rules decide what needs approval.', icon: 'shield' },
  full_access: { label: 'Full access', hint: 'Full access: most actions run without asking.', icon: 'warning' },
}

function platformClass(): string {
  const platform = typeof window !== 'undefined' ? window.electronAPI?.platform : undefined
  if (platform === 'darwin') return 'app-bar--mac'
  if (platform) return 'app-bar--caption'
  return ''
}

function WindowControls() {
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    if (!api?.windowControl) return
    let active = true
    let changed = false
    void api.isWindowMaximized?.().then((value) => { if (active && !changed) setMaximized(value) }, () => {})
    const stop = api.onWindowMaximized?.((value) => { changed = true; setMaximized(value) })
    return () => { active = false; stop?.() }
  }, [api])
  if (!api?.windowControl || !api.platform || api.platform === 'darwin') return null
  const control = (action: 'minimize' | 'toggle-maximize' | 'close') => { void api.windowControl?.(action).catch(() => {}) }
  const maximizeLabel = maximized ? 'Restore' : 'Maximize'
  return (
    <div className="app-bar-window-controls no-drag" role="group" aria-label="Window">
      <button type="button" className="app-bar-icon-button" onClick={() => control('minimize')} aria-label="Minimize" title="Minimize">
        <Icon name="minus" size={14} />
      </button>
      <button type="button" className="app-bar-icon-button" onClick={() => control('toggle-maximize')} aria-label={maximizeLabel} title={maximizeLabel}>
        {maximized ? <Icon name="copy" size={13} className="glyph-flip-x" /> : <Icon name="expand" size={13} />}
      </button>
      <button type="button" className="app-bar-icon-button app-bar-window-close" onClick={() => control('close')} aria-label="Close" title="Close">
        <Icon name="close" size={14} />
      </button>
    </div>
  )
}

export function AppBar({
  startup = false,
  sidebarCollapsed,
  onToggleSidebar,
  agentName,
  conversationTitle,
  conversationId,
  onRenameConversation,
  renameFeedback,
  status,
  approvalMode,
  onOpenPermissions,
  actions,
}: Props) {
  const titleButtonRef = useRef<HTMLButtonElement>(null)
  const {
    editingKey,
    draft,
    setDraft,
    inputRef,
    start,
    commit,
    cancel,
  } = useInlineRename<'active'>({
    onCommit: onRenameConversation ? (_key, trimmed) => onRenameConversation(trimmed) : undefined,
  })
  const editing = editingKey === 'active'
  useEffect(() => { cancel() }, [conversationId, cancel])
  const canRename = Boolean(conversationTitle && onRenameConversation)
  const mode = MODE_META[approvalMode] ?? MODE_META.default
  const toggleLabel = sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'

  const startEdit = () => {
    if (!canRename) return
    start('active', conversationTitle || '')
  }

  const commitEdit = () => commit('active', conversationTitle)

  if (startup) {
    return (
      <header className={`app-bar drag-region ${platformClass()}`}>
        <div className="app-bar-cap">
          <div className="app-bar-wordmark">
            <img src={appLogo} alt="" className="app-bar-logo" draggable={false} />
            <span>{resolveAgentName(agentName)}</span>
          </div>
        </div>
        <div className="app-bar-actions"><WindowControls /></div>
      </header>
    )
  }

  return (
    <header
      className={`app-bar chat-interface drag-region ${platformClass()} ${sidebarCollapsed ? 'app-bar--collapsed' : ''}`}
      data-status={status}
    >
      <div className="app-bar-cap">
        {sidebarCollapsed ? (
          <button
            type="button"
            onClick={onToggleSidebar}
            className="no-drag app-bar-icon-button"
            aria-label={toggleLabel}
            title={toggleLabel}
          >
            <img src={appLogo} alt="" className="app-bar-logo" draggable={false} />
          </button>
        ) : (
          <>
            <div className="app-bar-wordmark">
              <img src={appLogo} alt="" className="app-bar-logo" draggable={false} />
              <span className="ui-truncate">{resolveAgentName(agentName)}</span>
            </div>
            <button
              type="button"
              onClick={onToggleSidebar}
              className="no-drag app-bar-icon-button"
              aria-label={toggleLabel}
              title={toggleLabel}
            >
              <Icon name="sidebar" size={16} />
            </button>
          </>
        )}
      </div>

      <div className="app-bar-center">
        <div className="app-bar-capsule no-drag" role="group" aria-label="Current session">
          <span className="app-bar-status" aria-live="polite">
            <span className="app-bar-status-dot" aria-hidden="true" />
            {STATUS_LABEL[status]}
          </span>
          <span className="app-bar-divider" aria-hidden="true" />
          {editing ? (
            <input
              ref={inputRef}
              value={draft}
              disabled={Boolean(renameFeedback?.pending)}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={commitEdit}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return
                  void commitEdit()
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  cancel()
                  setTimeout(() => titleButtonRef.current?.focus(), 0)
                }
              }}
              className="app-bar-title-input"
              aria-label="Conversation title"
            />
          ) : (
            <h1
              className={`app-bar-title ${canRename ? 'app-bar-title--editable' : ''}`}
              title={canRename ? `${conversationTitle} — Click or press Enter to rename` : undefined}
              onClick={canRename ? startEdit : undefined}
            >
              {canRename ? (
                <button
                  ref={titleButtonRef}
                  type="button"
                  className="app-bar-title-btn"
                >
                  {conversationTitle}
                </button>
              ) : (
                conversationTitle || 'New chat'
              )}
            </h1>
          )}
          {renameFeedback?.error && (
            <span role="alert" className="app-bar-rename-error" title={renameFeedback.error}>
              {renameFeedback.error}
            </span>
          )}
          <span className="app-bar-divider" aria-hidden="true" />
          <button
            type="button"
            onClick={onOpenPermissions}
            className={`app-bar-mode app-bar-mode--${approvalMode}`}
            title={mode.hint}
            aria-label={`Permission mode: ${mode.label}`}
          >
            <Icon name={mode.icon} size={13} />
            {mode.label}
          </button>
        </div>
      </div>

      <div className="app-bar-actions">
        {actions}
        {window.electronAPI?.showCompanion && (
          <button
            type="button"
            className="no-drag app-bar-icon-button"
            aria-label="Open mascot companion"
            title="Open mascot companion"
            onClick={() => { void window.electronAPI?.showCompanion?.().catch(() => {}) }}
          >
            <Icon name="paw" size={16} />
          </button>
        )}
        <WindowControls />
      </div>
    </header>
  )
}

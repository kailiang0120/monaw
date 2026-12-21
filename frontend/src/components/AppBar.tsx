import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Cat, Copy, Minus, PanelLeftClose, PanelLeftOpen, ShieldAlert, ShieldCheck, ShieldHalf, Square, X } from 'lucide-react'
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

// The permission level is always on screen so a user never has to wonder how
// much the agent may do without asking.
const MODE_META: Record<ApprovalMode, { label: string; hint: string; Icon: typeof ShieldCheck }> = {
  default: { label: 'Default', hint: 'Routine actions run automatically; file changes and commands ask.', Icon: ShieldCheck },
  auto_review: { label: 'Auto Review', hint: 'AI reviews changes; uncertain actions ask you.', Icon: ShieldHalf },
  custom: { label: 'Custom', hint: 'Custom: your permission rules decide what needs approval.', Icon: ShieldHalf },
  full_access: { label: 'Full access', hint: 'Full access: most actions run without asking.', Icon: ShieldAlert },
}

function platformClass(): string {
  const platform = typeof window !== 'undefined' ? window.electronAPI?.platform : undefined
  if (platform === 'darwin') return 'app-bar--mac'
  if (platform) return 'app-bar--caption'
  return ''
}

// Windows and Linux get Monaw-styled window buttons; macOS keeps its traffic lights.
function WindowControls() {
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    if (!api?.windowControl) return
    let active = true
    let changed = false
    // A maximize event that arrives first is newer than this initial answer.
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
        <Minus size={15} aria-hidden="true" />
      </button>
      <button type="button" className="app-bar-icon-button" onClick={() => control('toggle-maximize')} aria-label={maximizeLabel} title={maximizeLabel}>
        {maximized ? <Copy size={12} className="-scale-x-100" aria-hidden="true" /> : <Square size={12} aria-hidden="true" />}
      </button>
      <button type="button" className="app-bar-icon-button app-bar-window-close" onClick={() => control('close')} aria-label="Close" title="Close">
        <X size={15} aria-hidden="true" />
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
  const ModeIcon = mode.Icon
  const ToggleIcon = sidebarCollapsed ? PanelLeftOpen : PanelLeftClose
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
            <img src={appLogo} alt="" className="h-6 w-6 shrink-0 object-contain" draggable={false} />
            <span>{resolveAgentName(agentName)}</span>
          </div>
        </div>
        <div className="app-bar-actions col-start-3"><WindowControls /></div>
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
            <img src={appLogo} alt="" className="h-6 w-6 object-contain" draggable={false} />
          </button>
        ) : (
          <>
            <div className="app-bar-wordmark">
              <img src={appLogo} alt="" className="h-6 w-6 shrink-0 object-contain" draggable={false} />
              <span className="truncate">{resolveAgentName(agentName)}</span>
            </div>
            <button
              type="button"
              onClick={onToggleSidebar}
              className="no-drag app-bar-icon-button"
              aria-label={toggleLabel}
              title={toggleLabel}
            >
              <ToggleIcon size={15} aria-hidden="true" />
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
                  className="max-w-full truncate rounded text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--st-focus)]"
                >
                  {conversationTitle}
                </button>
              ) : (
                conversationTitle || 'New chat'
              )}
            </h1>
          )}
          {renameFeedback?.error && <span role="alert" className="max-w-56 truncate text-[10px] text-st-danger" title={renameFeedback.error}>{renameFeedback.error}</span>}
          <span className="app-bar-divider" aria-hidden="true" />
          <button
            type="button"
            onClick={onOpenPermissions}
            className={`app-bar-mode app-bar-mode--${approvalMode}`}
            title={mode.hint}
            aria-label={`Permission mode: ${mode.label}`}
          >
            <ModeIcon size={12} aria-hidden="true" />
            {mode.label}
          </button>
        </div>
      </div>

      <div className="app-bar-actions">
        {actions}
        {window.electronAPI?.showCompanion && <button type="button" className="no-drag app-bar-icon-button"
          aria-label="Open mascot companion" title="Open mascot companion"
          onClick={() => { void window.electronAPI?.showCompanion?.().catch(() => {}) }}><Cat size={16} /></button>}
        <WindowControls />
      </div>

    </header>
  )
}

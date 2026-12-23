import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { ScheduledTask } from '../../lib/api/types'
import { humanizeSchedule, relativeTime } from '../../lib/scheduling/humanize'
import type { ItemActionFeedback } from '../../hooks/useItemActions'
import { Icon, type IconName } from '../ui/Icon'
import { InlineConfirm } from '../ui/InlineConfirm'
import { ItemFeedback } from '../ui/ItemFeedback'

interface Props {
  task: ScheduledTask
  feedback?: ItemActionFeedback
  onEdit: (id: string) => void
  onSelectRun: (conversationId: string) => void
  onToggleEnabled: (id: string, enabled: boolean) => void
  onDelete: (id: string) => void
  onRunNow: (id: string) => void
  onViewRuns: (task: ScheduledTask) => void
}

export function ScheduledTaskItem({
  task,
  feedback,
  onEdit,
  onSelectRun,
  onToggleEnabled,
  onDelete,
  onRunNow,
  onViewRuns,
}: Props) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const closeMenu = ({ restoreFocus }: { restoreFocus: boolean }) => {
    setMenuOpen(false)
    setConfirmingDelete(false)
    if (restoreFocus) triggerRef.current?.focus()
  }

  const menuItems = () => Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])

  useEffect(() => {
    if (!menuOpen) return
    menuItems()[0]?.focus()
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      setMenuOpen(false)
      setConfirmingDelete(false)
    }
    window.addEventListener('pointerdown', handlePointerDown)
    return () => window.removeEventListener('pointerdown', handlePointerDown)
  }, [menuOpen])

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeMenu({ restoreFocus: true })
      return
    }
    if (event.key === 'Tab') {
      closeMenu({ restoreFocus: false })
      return
    }
    const items = menuItems()
    if (items.length === 0) return
    const current = items.indexOf(document.activeElement as HTMLButtonElement)
    const move = (index: number) => {
      event.preventDefault()
      items[(index + items.length) % items.length].focus()
    }
    if (event.key === 'ArrowDown') move(current + 1)
    else if (event.key === 'ArrowUp') move(current < 0 ? items.length - 1 : current - 1)
    else if (event.key === 'Home') move(0)
    else if (event.key === 'End') move(items.length - 1)
  }
  const schedule = humanizeSchedule(task)
  const next = task.queued ? 'waiting to run' : task.enabled
    ? (task.nextRunAt ? `next ${relativeTime(task.nextRunAt)}` : 'no run scheduled')
    : 'paused'

  const openLastRun = () => {
    if (task.lastRunConversationId) onSelectRun(task.lastRunConversationId)
    else onEdit(task.id)
  }

  return (
    <div className="ui-relative">
      <div className="schedule-item ui-flex ui-center ui-gap-1">
        <button
          type="button"
          onClick={openLastRun}
          className="ui-flex ui-min-w-0 ui-flex-1 ui-start ui-gap-2 ui-p-0 ui-text-left"
          style={{ border: 0, background: 'transparent', color: 'inherit' }}
        >
          <Icon
            name="clock"
            size={12}
            className={`ui-shrink-0 ${task.enabled ? 'ui-accent-text' : 'ui-ink-2'}`}
            style={{ marginTop: 3 }}
          />
          <div className="ui-min-w-0 ui-flex-1">
            <span className="ui-block ui-truncate ui-text-s ui-ink">{task.title}</span>
            <span className="ui-block ui-truncate ui-text-s ui-ink-2">
              {schedule} · {next}
            </span>
          </div>
          <span
            className={statusDot(task)}
            style={{ marginTop: 6 }}
            title={statusLabel(task)}
          />
          <span className="sr-only">{statusLabel(task)}</span>
        </button>

        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => {
            event.stopPropagation()
            if (menuOpen) closeMenu({ restoreFocus: false })
            else setMenuOpen(true)
          }}
          className="st-btn st-btn-icon ui-shrink-0"
          aria-label={`Scheduled task actions for ${task.title}`}
        >
          <Icon name="more" size={13} />
        </button>
      </div>

      {menuOpen && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={`Actions for ${task.title}`}
          onKeyDown={handleMenuKeyDown}
          className="st-menu ui-absolute"
          style={{ right: 4, top: 'calc(100% + 2px)', width: '10.5rem', zIndex: 20 }}
        >
          {confirmingDelete ? (
            <div className="ui-flex ui-center ui-justify-between ui-gap-1 ui-px-1 ui-py-1">
              <span className="ui-text-s ui-ink-2" aria-hidden="true">Delete?</span>
              <InlineConfirm
                label={`Delete "${task.title}"?`}
                onConfirm={() => { closeMenu({ restoreFocus: false }); onDelete(task.id) }}
                onCancel={() => closeMenu({ restoreFocus: true })}
              />
            </div>
          ) : (
            <>
              <MenuButton disabled={Boolean(feedback?.pending)} label="Edit" onClick={() => { closeMenu({ restoreFocus: false }); onEdit(task.id) }} />
              <MenuButton disabled={Boolean(feedback?.pending)} icon="play" label="Run now" onClick={() => { closeMenu({ restoreFocus: true }); onRunNow(task.id) }} />
              <MenuButton
                icon="power"
                label={task.enabled ? 'Disable' : 'Enable'}
                disabled={Boolean(feedback?.pending)}
                onClick={() => { closeMenu({ restoreFocus: true }); onToggleEnabled(task.id, !task.enabled) }}
              />
              <MenuButton label="View runs" onClick={() => { closeMenu({ restoreFocus: false }); onViewRuns(task) }} />
              <MenuButton disabled={Boolean(feedback?.pending)} icon="delete" label="Delete" tone="red" onClick={() => setConfirmingDelete(true)} />
            </>
          )}
        </div>
      )}
      <ItemFeedback feedback={feedback} className="ui-px-2" />
    </div>
  )
}

function MenuButton({
  icon,
  label,
  tone = 'neutral',
  onClick,
  disabled,
}: {
  icon?: IconName
  label: string
  tone?: 'neutral' | 'red'
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      disabled={disabled}
      onClick={onClick}
      className={`st-menu-item ${tone === 'red' ? 'ui-danger-text' : ''}`.trim()}
      style={{ justifyContent: 'flex-start' }}
    >
      {icon && <Icon name={icon} size={12} />}
      {label}
    </button>
  )
}

function statusLabel(task: ScheduledTask): string {
  if (task.running) return 'Running now'
  if (task.queued) return 'Waiting to run'
  if (task.lastRunStatus === 'dead_letter') return 'Paused after repeated failures'
  if (!task.enabled) return 'Paused'
  if (task.lastRunStatus === 'ok') return 'Last run completed'
  if (task.lastRunStatus === 'error') return 'Last run failed'
  if (task.lastRunStatus === 'disabled_after_failures') return 'Paused after repeated failures'
  if (['skipped', 'overlap', 'queue_limit', 'global_concurrency_limit'].includes(task.lastRunStatus)) return 'Last run was skipped'
  return 'Has not run yet'
}

function statusDot(task: ScheduledTask): string {
  if (task.running) return 'st-dot st-dot-warn'
  if (task.queued) return 'st-dot st-dot-warn'
  if (!task.enabled) return 'st-dot'
  if (task.lastRunStatus === 'ok') return 'st-dot st-dot-ok'
  if (task.lastRunStatus === 'error' || task.lastRunStatus === 'disabled_after_failures') return 'st-dot st-dot-danger'
  if (['skipped', 'overlap', 'queue_limit', 'global_concurrency_limit'].includes(task.lastRunStatus)) return 'st-dot st-dot-warn'
  return 'st-dot'
}

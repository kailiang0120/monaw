import { useState } from 'react'
import type { ScheduledTask } from '../../lib/api/types'
import { Icon } from '../ui/Icon'
import { ScheduledRunHistory } from './ScheduledRunHistory'
import { ScheduledTaskItem } from './ScheduledTaskItem'
import type { ItemActionFeedback } from '../../hooks/useItemActions'

const STORAGE_KEY = 'scheduled_section_expanded'

interface Props {
  tasks: ScheduledTask[]
  actionFeedback?: Record<string, ItemActionFeedback>
  onCreate: () => void
  onEdit: (id: string) => void
  onSelectRun: (conversationId: string) => void
  onToggleEnabled: (id: string, enabled: boolean) => void
  onDelete: (id: string) => void
  onRunNow: (id: string) => void
}

export function ScheduledTasksList({
  tasks,
  actionFeedback,
  onCreate,
  onEdit,
  onSelectRun,
  onToggleEnabled,
  onDelete,
  onRunNow,
}: Props) {
  const [expanded, setExpanded] = useState(() => {
    if (typeof window === 'undefined') return true
    return window.localStorage.getItem(STORAGE_KEY) !== 'false'
  })
  const [showAll, setShowAll] = useState(false)
  const [historyTask, setHistoryTask] = useState<ScheduledTask | null>(null)
  const visibleTasks = showAll ? tasks : tasks.slice(0, 5)

  const toggleExpanded = () => {
    const next = !expanded
    setExpanded(next)
    window.localStorage.setItem(STORAGE_KEY, String(next))
  }

  return (
    <div className="ui-mb-3 ui-border-b" style={{ paddingBottom: 'var(--space-2)' }}>
      <div className="schedule-list-head">
        <button
          type="button"
          onClick={toggleExpanded}
          aria-expanded={expanded}
          className="schedule-toggle"
        >
          <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={12} className="ui-shrink-0 ui-ink-2" />
          <span className="section-label ui-min-w-0 ui-flex-1 ui-truncate">Scheduled</span>
          <span className="st-badge ui-tabular" style={{ height: 'auto', padding: '1px 6px', fontSize: 11 }}>
            {tasks.length}
          </span>
        </button>
        <button
          type="button"
          onClick={onCreate}
          className="st-btn st-btn-icon ui-shrink-0"
          aria-label="Create scheduled task"
          title="Create scheduled task"
        >
          <Icon name="add" size={12} />
        </button>
      </div>

      {expanded && (
        <div className="ui-stack-1 ui-px-1">
          {tasks.length === 0 ? (
            <button
              type="button"
              onClick={onCreate}
              className="schedule-item ui-flex ui-w-full ui-center ui-gap-2 ui-text-s ui-ink-2"
              style={{
                borderStyle: 'dashed',
                borderColor: 'var(--line)',
                background: 'transparent',
                height: 'var(--control)',
                paddingInline: 'var(--space-2)',
              }}
            >
              <Icon name="clock" size={12} />
              Add a scheduled prompt
            </button>
          ) : (
            visibleTasks.map((task) => (
              <ScheduledTaskItem
                key={task.id}
                task={task}
                feedback={actionFeedback?.[`task:${task.id}`]}
                onEdit={onEdit}
                onSelectRun={onSelectRun}
                onToggleEnabled={onToggleEnabled}
                onDelete={onDelete}
                onRunNow={onRunNow}
                onViewRuns={setHistoryTask}
              />
            ))
          )}
          {tasks.length > 5 && (
            <button
              type="button"
              onClick={() => setShowAll((value) => !value)}
              className="ghost-button ui-text-s"
              style={{ justifyContent: 'flex-start' }}
            >
              {showAll ? 'Show less' : `Show all ${tasks.length}`}
            </button>
          )}
        </div>
      )}

      {historyTask && (
        <ScheduledRunHistory
          task={historyTask}
          onClose={() => setHistoryTask(null)}
          onSelectRun={(conversationId) => {
            setHistoryTask(null)
            onSelectRun(conversationId)
          }}
        />
      )}
    </div>
  )
}

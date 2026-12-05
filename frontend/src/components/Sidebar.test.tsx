import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Sidebar } from './Sidebar'

afterEach(cleanup)

it('deletes directly from the trash button without a confirmation prompt', () => {
  const onDelete = vi.fn()
  render(<Sidebar conversations={[{ id: 'old', title: 'Old chat', created_at: '2026-12-05', workspace_dir: '' }]}
    activeId="old" collapsed={false} onToggleCollapsed={vi.fn()} onNewChat={vi.fn()} onSelect={vi.fn()}
    onDelete={onDelete} onOpenSettings={vi.fn()} scheduledTasks={[]}
    onOpenScheduledTaskCreate={vi.fn()} onOpenScheduledTaskEdit={vi.fn()} onSelectScheduledRun={vi.fn()}
    onToggleScheduledTaskEnabled={vi.fn()} onDeleteScheduledTask={vi.fn()} onRunScheduledTask={vi.fn()}
    theme="dark" onToggleTheme={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Delete Old chat' }))
  expect(onDelete).toHaveBeenCalledExactlyOnceWith('old')
  expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
})

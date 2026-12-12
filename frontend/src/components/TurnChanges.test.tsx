import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { TurnChanges } from './TurnChanges'
import type { ToolCall } from '../hooks/useChat'

const write = (path: string): ToolCall => ({
  tool: 'fs_write', input: JSON.stringify({ path, content: '' }), output: '{"status":"ok"}', status: 'ok',
})

describe('TurnChanges', () => {
  afterEach(cleanup)

  it('renders nothing for a reply that changed nothing', () => {
    const { container } = render(<TurnChanges toolCalls={[{ tool: 'fs_read', input: '{"path":"a"}', status: 'ok' }]} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('keeps the first filename visible when folded and expands long lists', () => {
    render(<TurnChanges toolCalls={Array.from({ length: 8 }, (_, index) => write(`src/file-${index}.ts`))} />)
    const region = screen.getByRole('region', { name: 'Changes in this reply' })
    expect(region).toHaveTextContent('8 files changed')
    expect(screen.getByText('file-0.ts …')).toBeVisible()
    expect(screen.getByText('file-1.ts')).not.toBeVisible()
    fireEvent.click(screen.getByText('8 files changed'))
    expect(screen.getByText('file-1.ts')).toBeVisible()
    expect(screen.queryByText('file-7.ts')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Show 2 more/ }))
    expect(screen.getByText('file-7.ts')).toBeVisible()
    fireEvent.click(screen.getByText('8 files changed'))
    expect(screen.getByText('file-1.ts')).not.toBeVisible()
  })

  it('only claims known file writes and discloses the shell boundary', () => {
    const command = { tool: 'exec', input: '{"command":"npm run build"}', status: 'ok', output: 'done' }
    const { rerender } = render(<TurnChanges toolCalls={[command]} />)
    expect(screen.queryByLabelText('Changes in this reply')).not.toBeInTheDocument()
    rerender(<TurnChanges toolCalls={[command, write('src/entry.ts')]} />)
    fireEvent.click(screen.getByText('1 file changed'))
    expect(screen.getByText('Files changed by shell commands are not listed.')).toBeVisible()
  })
})

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ExecutionEnvironment } from '../lib/api/types'
import { ApprovalToast } from './ApprovalToast'
import { ExecutionEnvironment as ExecutionEnvironmentPanel } from './ExecutionEnvironment'
import { MessageBubble } from './MessageBubble'
import { ToolActivityGroup } from './chat/MessageToolActivity'

const { pending } = vi.hoisted(() => ({ pending: vi.fn() }))
vi.mock('../lib/api/approvals', () => ({
  fetchPendingApprovals: pending, approveTicket: vi.fn(), rejectTicket: vi.fn(),
}))

const environment: ExecutionEnvironment = {
  backend: 'local_direct', summary: 'Runs on your PC — no filesystem or network isolation',
  workspace: 'C:/work', execution_workspace: 'C:/work', shell: 'powershell',
  filesystem: 'Host filesystem accessible', network: 'Configured network deny is not enforced',
  writes: 'Writes affect host files directly', approval_required: true,
  reason: 'Docker is unavailable', scope: 'Shell command only; personal Chrome uses its own permissions.',
}

afterEach(() => { cleanup(); vi.clearAllMocks() })

it('shows the host boundary beside the streaming approval action', () => {
  render(<MessageBubble message={{ id: '1', role: 'assistant', content: '', approvals: [{
    type: 'required', ticket_id: 'ticket', action: 'Run command', reason: '', execution_environment: environment,
  }] }} />)
  expect(screen.getByText(environment.summary)).toBeInTheDocument()
  expect(screen.getByText(environment.network)).toBeInTheDocument()
  expect(screen.getByText('Workspace: C:/work')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled()
})

it('retains the environment in resumed approval progress', () => {
  render(<MessageBubble message={{ id: '2', role: 'assistant', content: '', approvals: [{
    type: 'resumed', ticket_id: 'ticket', action: 'Run command', reason: '', execution_environment: environment,
  }] }} />)
  expect(screen.getByText('Executing')).toBeInTheDocument()
  expect(screen.getByText('Runs on your PC, no isolation')).toBeVisible()
})

it('shows the same environment in a polled approval toast', async () => {
  pending.mockResolvedValue([{ id: 'ticket', action_description: 'Run command', reason: '',
    payload: { args: { sandbox: { execution_environment: environment } } } }])
  render(<ApprovalToast conversationId="chat" isStreaming={false} />)
  expect(await screen.findByText(environment.summary)).toBeInTheDocument()
  expect(screen.getByText(environment.writes)).toBeInTheDocument()
})

it('says what happened first and keeps the environment and raw result folded', () => {
  render(<ToolActivityGroup messageId="3" toolCalls={[{
    tool: 'exec', input: '{"command":"echo hi"}', output: JSON.stringify({
      status: 'ok', sandbox: { execution_environment: environment },
    }),
  }]} />)
  fireEvent.click(screen.getByRole('button', { expanded: false }))
  fireEvent.click(screen.getByRole('button', { expanded: false }))
  expect(screen.getByText('Finished.')).toBeVisible()
  expect(screen.getByText(environment.network)).not.toBeVisible()
  expect(screen.getByText('Result')).not.toBeVisible()
  fireEvent.click(screen.getByText('Runs on your PC, no isolation'))
  expect(screen.getByText(environment.network)).toBeVisible()
  fireEvent.click(screen.getByText('Technical details'))
  expect(screen.getByText('Result')).toBeVisible()
})

it('marks a host run on the collapsed group and its own row, not a Docker run', () => {
  const docker: ExecutionEnvironment = { ...environment, backend: 'docker', summary: 'Runs in Docker', on_host: false }
  render(<ToolActivityGroup messageId="5" toolCalls={[
    { tool: 'exec', input: '{}', output: JSON.stringify({ status: 'ok', sandbox: { execution_environment: { ...environment, on_host: true } } }) },
    { tool: 'exec', input: '{}', output: JSON.stringify({ status: 'ok', sandbox: { execution_environment: docker } }) },
  ]} />)
  expect(screen.getAllByText('On your PC')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { expanded: false }))
  expect(screen.getAllByText('On your PC')).toHaveLength(2)
})

it('keeps the host badge on a history preview too short to parse', () => {
  render(<ToolActivityGroup messageId="7" toolCalls={[
    { tool: 'exec', input: '{}', output: '{"sandbox": {"backend": "local_dir\n\n[history preview truncated]', previewOnly: true, onHost: true },
  ]} />)
  expect(screen.getByText('On your PC')).toBeInTheDocument()
})

it('leaves the group unmarked when every command ran in Docker', () => {
  const docker: ExecutionEnvironment = { ...environment, backend: 'docker', summary: 'Runs in Docker', on_host: false }
  render(<ToolActivityGroup messageId="6" toolCalls={[
    { tool: 'exec', input: '{}', output: JSON.stringify({ status: 'ok', sandbox: { execution_environment: docker } }) },
  ]} />)
  expect(screen.queryByText('On your PC')).not.toBeInTheDocument()
})

it('says when a host run asks every time or needs the user rather than Auto Review', () => {
  const { rerender } = render(<ExecutionEnvironmentPanel environment={{ ...environment, always_ask: true }} />)
  expect(screen.getByText('Asks you every time: runs on your PC instead of Docker')).toBeInTheDocument()
  rerender(<ExecutionEnvironmentPanel environment={{ ...environment, always_ask: true, user_review_only: true }} />)
  expect(screen.getByText(/Auto Review cannot approve untrusted commands/)).toBeInTheDocument()
})

it('keeps malformed tool output available without rendering an invalid disclosure', () => {
  render(<ToolActivityGroup messageId="4" toolCalls={[{
    tool: 'exec', input: '{}', output: JSON.stringify({ sandbox: { execution_environment: { summary: {} } } }),
  }]} />)
  fireEvent.click(screen.getByRole('button', { expanded: false }))
  fireEvent.click(screen.getByRole('button', { expanded: false }))
  expect(screen.queryByLabelText('Execution environment')).not.toBeInTheDocument()
  expect(screen.getByText('Result')).toBeInTheDocument()
})

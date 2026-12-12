import { BookOpen } from 'lucide-react'
import type { Message, PlaybookRunProgress } from '../../hooks/useChat'
import { isBrowserAction } from '../../lib/browserActivity'
import { TurnChanges } from '../TurnChanges'
import { ToolActivityGroup } from './MessageToolActivity'

const PLAYBOOK_STATUS = {
  running: 'Running playbook',
  ok: 'Playbook completed',
  cancelled: 'Playbook stopped',
  needs_review: 'Playbook needs review',
  error: 'Playbook failed',
}

function PlaybookStatus({ run }: { run: PlaybookRunProgress }) {
  const interrupted = run.status === 'needs_review' || run.status === 'error'
  const step = interrupted && run.failedStep !== undefined ? ` at step ${run.failedStep + 1}` : ''
  const tone = run.status === 'error' ? 'text-st-danger' : interrupted ? 'text-st-warn' : 'text-st-text-muted'
  return (
    <div role="status" aria-label="Playbook replay status" className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1 text-xs text-st-text-muted">
      <BookOpen size={14} aria-hidden className={tone} />
      <span className={`font-medium ${tone}`}>{PLAYBOOK_STATUS[run.status]}{step}</span>
      {run.name && <span className="min-w-0 break-words">{run.name}</span>}
      {run.match === 'semantic' && <span>Matched by meaning using the model.</span>}
      {run.healedSteps.length > 0 && (
        <span>
          Repaired {run.healedSteps.length === 1 ? 'step' : 'steps'} {run.healedSteps.map(({ step, version }) => `${step + 1} (version ${version})`).join(', ')}
        </span>
      )}
    </div>
  )
}

/** Browser controls have their own live row. Other tool results stay folded until requested. */
export function ReplyActivity({ message }: { message: Message }) {
  const playbook = message.playbookRun?.status === 'running' && message.streaming === false
    ? { ...message.playbookRun, status: 'cancelled' as const }
    : message.playbookRun
  const calls = message.streaming ? [] : (
    message.toolCalls ?? message.activityItems?.flatMap(item => item.type === 'tool' ? [item.toolCall] : []) ?? []
  ).filter(call => !isBrowserAction(call.tool))
  if (!playbook && !calls.length) return null

  return (
    <div className="min-w-0 space-y-1">
      {playbook && <PlaybookStatus run={playbook} />}
      {calls.length > 0 && (
        <>
          <TurnChanges toolCalls={calls} />
          <ToolActivityGroup messageId={message.id} toolCalls={calls} />
        </>
      )}
    </div>
  )
}

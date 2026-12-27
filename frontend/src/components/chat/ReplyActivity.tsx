import { Icon } from '../ui/Icon'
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
  const tone = run.status === 'error' ? 'ui-danger-text' : interrupted ? 'ui-warn-text' : 'ui-ink-2'
  return (
    <div role="status" aria-label="Playbook replay status" className="ui-flex ui-wrap ui-center ui-gap-2 ui-py-1 ui-text-s ui-ink-2">
      <Icon name="book" size={14} className={tone} />
      <span className={`ui-font-medium ${tone}`}>{PLAYBOOK_STATUS[run.status]}{step}</span>
      {run.name && <span className="ui-min-w-0 ui-break-words">{run.name}</span>}
      {run.match === 'semantic' && <span>Matched by meaning using the model.</span>}
      {run.healedSteps.length > 0 && (
        <span>
          Repaired {run.healedSteps.length === 1 ? 'step' : 'steps'} {run.healedSteps.map(({ step, version }) => `${step + 1} (version ${version})`).join(', ')}
        </span>
      )}
    </div>
  )
}

/** Browser controls have their own live row. Other tools show their latest step while they run; results stay folded until requested. */
export function ReplyActivity({ message }: { message: Message }) {
  const playbook = message.playbookRun?.status === 'running' && message.streaming === false
    ? { ...message.playbookRun, status: 'cancelled' as const }
    : message.playbookRun
  const calls = (
    message.toolCalls ?? message.activityItems?.flatMap(item => item.type === 'tool' ? [item.toolCall] : []) ?? []
  ).filter(call => !isBrowserAction(call.tool))
  if (!playbook && !calls.length) return null

  return (
    <div className="ui-min-w-0 ui-stack-1">
      {playbook && <PlaybookStatus run={playbook} />}
      {calls.length > 0 && (
        <>
          {!message.streaming && <TurnChanges toolCalls={calls} />}
          <ToolActivityGroup messageId={message.id} toolCalls={calls} live={message.streaming === true}
            answering={Boolean((message.previewContent || message.content).trim())} />
        </>
      )}
    </div>
  )
}

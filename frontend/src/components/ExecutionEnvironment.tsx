import { Icon } from './ui/Icon'
import type { ExecutionEnvironment as Environment } from '../lib/api/types'

const HOST_BACKENDS = new Set(['local_direct', 'local_restricted'])

export function runsOnHost(environment?: Environment): boolean {
  if (!environment) return false
  return environment.on_host ?? HOST_BACKENDS.has(environment.backend)
}

function approvalText(environment: Environment): string {
  if (environment.user_review_only) return 'Needs your own approval: Auto Review cannot approve untrusted commands on your PC'
  if (environment.always_ask) return 'Asks you every time: runs on your PC instead of Docker'
  return environment.approval_required
    ? 'Explicit approval required by your permission mode'
    : 'Approval follows your permission mode; no explicit confirmation required'
}

export function ExecutionEnvironment({ environment }: { environment?: Environment }) {
  if (!environment) return null
  const onHost = runsOnHost(environment)
  return (
    <div
      className={`action-card ui-stack-1 ui-text-s ui-ink-2 ${onHost ? 'action-card--warn' : ''}`.trim()}
      aria-label="Execution environment"
    >
      <p className={`ui-flex ui-start ui-gap-2 ui-font-strong ${onHost ? 'ui-warn-text' : 'ui-ink'}`}>
        {onHost && <Icon name="warning" size={12} className="ui-shrink-0 ui-warn-text" style={{ marginTop: '3px' }} />}
        <span>{environment.summary}</span>
      </p>
      <p>Backend: {environment.backend}{environment.shell ? ` · ${environment.shell}` : ''}</p>
      {environment.image && <p className="ui-break-all">Image: {environment.image}</p>}
      {environment.workspace && <p className="ui-break-all">Workspace: {environment.workspace}</p>}
      {environment.execution_workspace !== environment.workspace && <p>Runs in: {environment.execution_workspace}</p>}
      <p>{environment.filesystem}</p>
      <p>{environment.network}</p>
      <p>{environment.writes}</p>
      <p className={environment.always_ask || environment.user_review_only ? 'ui-warn-text' : undefined}>{approvalText(environment)}</p>
      {environment.reason && <p>{environment.reason}</p>}
      <p className="ui-ink-2">{environment.scope}</p>
    </div>
  )
}

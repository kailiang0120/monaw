import { ChoiceCard, SettingsCard } from '../../components/ui/Panel'
import type { AgentSettings } from '../../lib/api/types'

type ExecutionDetail = AgentSettings['execution_detail']

const EXECUTION_DETAIL_CHOICES: Array<{
  value: ExecutionDetail
  title: string
  summary: string
  description: string
}> = [
  {
    value: 'simple',
    title: 'Concise',
    summary: 'Keep the chat focused.',
    description: 'Show progress, approvals and essential controls.',
  },
  {
    value: 'detailed',
    title: 'Detailed',
    summary: 'Inspect timing and operations.',
    description: 'Expand Execution details below the chat to review current or previous runs.',
  },
  {
    value: 'developer',
    title: 'Developer',
    summary: 'Troubleshoot a run.',
    description: 'Adds technical diagnostics, recent events and operation IDs to Detailed mode.',
  },
]

export function ExecutionDetailSetting({
  value,
  onChange,
}: {
  value: ExecutionDetail
  onChange: (value: ExecutionDetail) => void
}) {
  return (
    <SettingsCard
      title="Execution detail"
      description="Choose how much execution information to show in chat."
      footnote="This changes display only. It does not change permissions or how a Run executes."
    >
      <div className="ui-grid-3 ui-gap-2 ui-p-4" role="group" aria-label="Execution detail mode">
        {EXECUTION_DETAIL_CHOICES.map((choice) => (
          <ChoiceCard
            key={choice.value}
            ariaLabel={choice.title}
            title={choice.title}
            summary={choice.summary}
            description={choice.description}
            selected={value === choice.value}
            onSelect={() => onChange(choice.value)}
          />
        ))}
      </div>
    </SettingsCard>
  )
}

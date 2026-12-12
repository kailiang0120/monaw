import { useEffect, useMemo, useRef, useState } from 'react'
import { actionErrorMessage } from '../../hooks/useItemActions'
import { useDiscardPrompt } from '../../hooks/useDiscardPrompt'
import { AlertCircle, Clock, Play, X } from 'lucide-react'
import { DialogShell, DiscardConfirmBar } from '../ui/DialogShell'
import {
  createScheduledTask,
  fetchTelegramChats,
  previewSchedule,
  runScheduledTaskNow,
  updateScheduledTask,
} from '../../lib/api/scheduledTasks'
import type {
  ScheduleKind,
  ScheduledTask,
  ScheduledTaskInput,
  ScheduledTaskOverlapPolicy,
  TelegramChatTarget,
} from '../../lib/api/types'
import {
  ChoiceCard,
  FolderInput,
  Note,
  SettingsCard,
  StackedRow,
  SwitchRow,
} from '../ui/Panel'
import { Dropdown } from '../Dropdown'
import { ModelPicker } from '../ModelPicker'
import { useModelCatalogState, refreshModelCatalog } from '../../hooks/useModelCatalog'
import type { ModelSelection } from '../../lib/modelSelection'
import { ScheduleEditor } from './ScheduleEditor'
import { library, businessDate, bindingOf, type Version } from '../../lib/api/reports'
import { resolveName } from '../../features/playbooks/ReportSources'

/**
 * "Skip / Queue / Replace" tells you the mechanism but not the consequence.
 * Each option says what actually happens to the run you care about.
 */
const OVERLAP_OPTIONS: Array<{
  value: ScheduledTaskOverlapPolicy
  label: string
  summary: string
}> = [
  {
    value: 'skip',
    label: 'Skip the new run',
    summary: 'Let the current run finish and wait for the next scheduled time.',
  },
  {
    value: 'queue',
    label: 'Wait in line',
    summary: 'Start the new run as soon as the current one finishes.',
  },
  {
    value: 'cancel_previous',
    label: 'Cancel and restart',
    summary: 'Request cancellation, then start the new run when the previous work has stopped.',
  },
]

interface Props {
  task?: ScheduledTask | null
  defaultWorkflow?: Version
  defaultWorkspace?: string
  defaultModel?: { provider: 'openai' | 'gemini' | 'codex'; model_name: string; reasoning_effort: string }
  onClose: () => void
  onSaved: () => void
  onRunConversation: (conversationId: string) => void
}

export function ScheduledTaskDialog({
  task,
  defaultWorkflow,
  defaultWorkspace = '',
  defaultModel,
  onClose,
  onSaved,
  onRunConversation,
}: Props) {
  const [workflowMode, setWorkflowMode] = useState(Boolean(defaultWorkflow || task?.workflowBinding))
  const [binding, setBinding] = useState(task?.workflowBinding ?? (defaultWorkflow && bindingOf(defaultWorkflow)))
  const [versions, setVersions] = useState<Version[]>(defaultWorkflow ? [defaultWorkflow] : [])
  const [previewDate, setPreviewDate] = useState('')
  const selected = versions.find(v => v.workflow_id === binding?.workflow_id && v.version === binding.version)
  const [workspaceDir, setWorkspaceDir] = useState(task?.workspaceDir ?? defaultWorkspace)
  const [choosingWorkspace, setChoosingWorkspace] = useState(false)
  const [followDefaultModel, setFollowDefaultModel] = useState(task ? !task.modelProvider : !defaultModel)
  const { catalog: modelOptions, status: modelCatalogStatus } = useModelCatalogState()
  const [pinnedModel, setPinnedModel] = useState<ModelSelection>(() => task?.modelProvider ? {
    provider: task.modelProvider, model_name: task.modelName ?? '', reasoning_effort: (task.modelReasoningEffort || 'medium') as ModelSelection['reasoning_effort'],
  } : defaultModel ? { ...defaultModel, reasoning_effort: defaultModel.reasoning_effort as ModelSelection['reasoning_effort'] }
    : { provider: 'openai', model_name: '', reasoning_effort: 'medium' })
  const [title, setTitle] = useState(task?.title ?? defaultWorkflow?.name ?? '')
  const [prompt, setPrompt] = useState(task?.prompt ?? '')
  const [scheduleKind, setScheduleKind] = useState<ScheduleKind>(task?.scheduleKind ?? (defaultWorkflow ? 'cron' : 'interval'))
  const [cronExpr, setCronExpr] = useState(task?.cronExpr ?? (defaultWorkflow ? '0 9 * * *' : '0 8 * * 1-5'))
  const [intervalSeconds, setIntervalSecs] = useState(task?.intervalSeconds ?? 3600)
  const [runAt, setRunAt] = useState(() => toZonedDateTimeInput(task?.runAt, task?.timezone))
  const [timezone, setTimezone] = useState(
    task?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC',
  )
  const [enabled, setEnabled] = useState(task?.enabled ?? true)
  const [notifyTelegram, setNotifyTelegram] = useState(task?.notifyTelegram ?? false)
  const [telegramChatId, setTelegramChatId] = useState(task?.telegramChatId ?? '')
  const [telegramChats, setTelegramChats] = useState<TelegramChatTarget[]>([])
  const [reuseConversation, setReuseConversation] = useState(task?.reuseConversation ?? false)
  const [overlapPolicy, setOverlapPolicy] = useState<ScheduledTaskOverlapPolicy>(
    task?.overlapPolicy ?? 'skip',
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [checkingRun, setCheckingRun] = useState(false)
  const { confirming: confirmDiscard, ask: askDiscard, keepEditing, keepEditingRef } = useDiscardPrompt()
  const mounted = useRef(true)
  const titleTouched = useRef(Boolean(task?.title))
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  // Auto-fill the title from the first line of the prompt until the user edits Title.
  useEffect(() => {
    if (!titleTouched.current) {
      setTitle(workflowMode ? selected?.name ?? '' : prompt.trim().replace(/\s+/g, ' ').slice(0, 60))
    }
  }, [prompt, workflowMode, selected])

  useEffect(() => {
    if (!workflowMode) return
    let active = true
    void library().then(data => {
      if (active) setVersions(data.versions.filter(v => !v.config.sample && v.schedule_ready))
    }).catch(() => { if (active) setError('Could not load verified workflows.') })
    return () => { active = false }
  }, [workflowMode])

  useEffect(() => {
    if (!workflowMode || !binding) return
    let active = true
    setPreviewDate('')
    const timer = window.setTimeout(() => {
      // New interval tasks run within one minute of saving, then follow the full cadence.
      const firstInterval = !task && scheduleKind === 'interval' ? Math.min(60, intervalSeconds) : intervalSeconds
      void previewSchedule({ scheduleKind, cronExpr, intervalSeconds: firstInterval, runAt, timezone }).then(({ next }) => {
        if (active && next.length) setPreviewDate(businessDate(timezone, binding.date_offset, new Date(next[0])))
      }).catch(() => { if (active) setPreviewDate('') })
    }, 250)
    return () => { active = false; window.clearTimeout(timer) }
  }, [workflowMode, binding, timezone, scheduleKind, cronExpr, intervalSeconds, runAt, task])

  const buildInput = (): ScheduledTaskInput => ({
    title: title.trim(),
    prompt: workflowMode ? '' : prompt.trim(),
    workflowBinding: workflowMode ? binding : task?.workflowBinding ? null : undefined,
    scheduleKind,
    cronExpr: scheduleKind === 'cron' ? cronExpr.trim() : '',
    intervalSeconds: scheduleKind === 'interval' ? intervalSeconds : 0,
    runAt: scheduleKind === 'once' ? runAt : '',
    timezone,
    enabled,
    overlapPolicy,
    notifyTelegram,
    telegramChatId: notifyTelegram ? telegramChatId.trim() : '',
    reuseConversation,
    workspaceDir: workflowMode ? selected?.config.workspace_dir ?? task?.workspaceDir : workspaceDir.trim(),
    modelProvider: workflowMode || followDefaultModel ? '' : pinnedModel?.provider ?? '',
    modelName: workflowMode || followDefaultModel ? '' : pinnedModel?.model_name ?? '',
    modelReasoningEffort: workflowMode || followDefaultModel ? '' : pinnedModel?.reasoning_effort ?? '',
  })

  // Closing never silently throws away edits; at the discard prompt Escape keeps editing.
  const [initialInput, setInitialInput] = useState(() => JSON.stringify(buildInput()))
  const currentInput = JSON.stringify(buildInput())
  const isDirty = currentInput !== initialInput
  const isDirtyRef = useRef(isDirty)
  isDirtyRef.current = isDirty

  useEffect(() => {
    if (!notifyTelegram) return
    let cancelled = false
    fetchTelegramChats()
      .then((chats) => {
        if (cancelled) return
        setTelegramChats(chats)
        if (chats[0]) {
          setTelegramChatId((current) => {
            if (current.trim()) return current
            if (task && !isDirtyRef.current) {
              setInitialInput(JSON.stringify({ ...buildInput(), telegramChatId: chats[0].id }))
            }
            return chats[0].id
          })
        }
      })
      .catch(() => {
        if (!cancelled) setTelegramChats([])
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notifyTelegram])

  const canSave = useMemo(
    () => Boolean(
      title.trim()
      && (workflowMode ? selected : prompt.trim())
      && (scheduleKind !== 'once' || runAt.trim())
      && (scheduleKind !== 'cron' || cronExpr.trim())
      && !saving
      && !choosingWorkspace,
    ),
    [title, prompt, workflowMode, selected, scheduleKind, runAt, cronExpr, saving, choosingWorkspace],
  )

  const requestClose = () => {
    if (isDirty && !saving) {
      askDiscard()
      return
    }
    onClose()
  }

  const save = async () => {
    if (!canSave) return
    setSaving(true)
    setError('')
    try {
      if (task) await updateScheduledTask(task.id, buildInput())
      else await createScheduledTask(buildInput())
      if (!mounted.current) return
      onSaved()
      onClose()
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : 'Failed to save scheduled task')
    } finally {
      if (mounted.current) setSaving(false)
    }
  }

  const runNow = async () => {
    if (!task) return
    setSaving(true)
    setError('')
    try {
      const result = await runScheduledTaskNow(task.id)
      if (!mounted.current) return
      onSaved()
      onRunConversation(result.conversationId)
      onClose()
    } catch (err) {
      if (mounted.current) {
        setCheckingRun(true)
        setError(actionErrorMessage(err, 'Could not confirm the run. Check it before starting another.'))
      }
    } finally {
      if (mounted.current) setSaving(false)
    }
  }

  const fillTelegramChat = async () => {
    try {
      const chats = await fetchTelegramChats()
      setTelegramChats(chats)
      if (chats[0]) setTelegramChatId(chats[0].id)
    } catch {
      // A failed lookup just leaves the field for manual entry.
    }
  }

  return (
    <DialogShell
      ariaLabel={task ? 'Edit scheduled task' : 'New scheduled task'}
      onClose={requestClose}
      onEscape={() => (confirmDiscard ? keepEditing() : requestClose())}
      className="flex min-h-0 max-h-full w-full max-w-2xl flex-col overflow-hidden"
    >
      <header className="st-divider-b flex shrink-0 items-center justify-between gap-3 px-5 py-4">
        <div className="flex items-center gap-3">
          <div
            className="flex h-9 w-9 items-center justify-center rounded-lg"
            style={{ background: 'var(--st-accent-soft)', color: 'var(--st-accent-text)' }}
          >
            <Clock size={16} />
          </div>
          <div>
            <h2 className="st-title">{task ? 'Edit scheduled task' : 'New scheduled task'}</h2>
          </div>
        </div>
        <button
          type="button"
          onClick={requestClose}
          className="st-btn st-btn-ghost st-btn-icon shrink-0"
          aria-label="Close"
        >
          <X size={15} />
        </button>
      </header>

      <div className="st-scroll min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
        <SettingsCard>
          <StackedRow label="Run">
            <div className="flex gap-2">
              <button type="button" aria-pressed={!workflowMode} className={'st-btn ' + (!workflowMode ? 'st-btn-secondary' : 'st-btn-ghost')}
                onClick={() => setWorkflowMode(false)}>Prompt task</button>
              <button type="button" aria-pressed={workflowMode} className={'st-btn ' + (workflowMode ? 'st-btn-secondary' : 'st-btn-ghost')}
                onClick={() => setWorkflowMode(true)}>Saved workflow</button>
            </div>
          </StackedRow>
          {workflowMode ? <StackedRow label="Verified file workflow">
            <select aria-label="Verified file workflow" className="st-input" value={selected ? versions.indexOf(selected) : ''}
              onChange={event => setBinding(bindingOf(versions[Number(event.target.value)], binding?.date_offset))}>
              <option value="" disabled>Select a version</option>
              {versions.map((v, i) => <option key={v.workflow_id + '/' + v.version} value={i}>{v.name} · v{v.version}</option>)}
            </select>
            {!selected && <p className="st-desc">Save a local file comparison in Report workflows and verify two business dates, then select a version.</p>}
            {binding && selected && <>
              <p className="st-desc break-all">{selected.config.workspace_dir}</p>
              <label className="st-label block">Days before the scheduled date
                <input type="number" min="0" max="31" step="1" className="st-input" value={-binding.date_offset}
                  onChange={e => setBinding({ ...binding, date_offset: -Number(e.target.value) })} />
              </label>
              <p className="st-desc break-words">{previewDate ? 'Expected on ' + previewDate + ' · ' +
                resolveName(selected.config.shop.path, previewDate) + ' / ' + resolveName(selected.config.warehouse.path, previewDate)
                : 'Choose a valid time to preview filenames.'}</p>
              <p className="st-hint">Runs locally without a model. Unattended writes require a permitted output folder inside the Monaw workspace without approval prompts.</p>
            </>}
          </StackedRow> : <>
          <StackedRow label="Workspace">
            <FolderInput
              ariaLabel="Workspace"
              value={workspaceDir}
              placeholder="Default workspace"
              disabled={saving}
              mono={false}
              showBrowseWithoutElectron
              browseAriaLabel="Choose scheduled task folder"
              onChoosingChange={setChoosingWorkspace}
              onChange={setWorkspaceDir}
            />
          </StackedRow>
            <div className="st-row-stacked">
              <ModelPicker label="Scheduled task model" value={pinnedModel} catalog={modelOptions}
                loading={modelCatalogStatus === 'loading'} onRetry={() => { void refreshModelCatalog(true) }}
                followDefault={followDefaultModel} onFollowDefault={() => setFollowDefaultModel(true)}
                onChange={(selection) => { setPinnedModel(selection); setFollowDefaultModel(false) }} />
            </div>
          </>}
            <StackedRow label="Title">
              <input
                value={title}
                aria-label="Title"
                onChange={(e) => {
                  titleTouched.current = true
                  setTitle(e.target.value)
                }}
                className="st-input"
                placeholder="Morning briefing"
              />
            </StackedRow>
            {!workflowMode && <StackedRow label="Prompt">
              <textarea
                value={prompt}
                aria-label="Prompt"
                onChange={(e) => setPrompt(e.target.value)}
                rows={5}
                className="st-input min-h-[100px] resize-y font-mono leading-relaxed"
                placeholder="Summarise my unread emails and list today's calendar."
              />
            </StackedRow>}
          </SettingsCard>

          <SettingsCard title="When to run">
            <div className="p-4">
              <ScheduleEditor
                scheduleKind={scheduleKind}
                cronExpr={cronExpr}
                intervalSeconds={intervalSeconds}
                runAt={runAt}
                timezone={timezone}
                onScheduleKindChange={setScheduleKind}
                onCronExprChange={setCronExpr}
                onIntervalSecondsChange={setIntervalSecs}
                onRunAtChange={setRunAt}
                onTimezoneChange={setTimezone}
              />
            </div>
          </SettingsCard>

          <SettingsCard title="Where the results go">
            <SwitchRow
              label="Keep all runs in one conversation"
              description="Every run continues the same chat, so the agent can see what happened last time. Off means each run starts fresh with no memory of previous runs."
              checked={reuseConversation}
              onChange={setReuseConversation}
            />
            <SwitchRow
              label="Send the result to Telegram"
              description={workflowMode ? 'Send only new stockouts and issues requiring attention.' : 'Also delivers each finished run to a Telegram chat. Needs a bot token saved under Settings → Connections.'}
              checked={notifyTelegram}
              onChange={setNotifyTelegram}
            />
            {notifyTelegram && (
              <StackedRow
                label="Telegram chat"
                description="Which conversation the result is delivered to."
                action={
                  <button type="button" onClick={fillTelegramChat} className="st-btn st-btn-ghost">
                    Use most recent
                  </button>
                }
              >
                {telegramChats.length > 0 ? (
                  <Dropdown
                    ariaLabel="Telegram chat"
                    value={telegramChatId}
                    onChange={setTelegramChatId}
                    options={telegramChats.map((chat) => ({ value: chat.id, label: chat.label }))}
                  />
                ) : (
                  <input
                    value={telegramChatId}
                    aria-label="Telegram chat"
                    onChange={(e) => setTelegramChatId(e.target.value)}
                    className="st-input"
                    placeholder="Telegram chat ID"
                  />
                )}
              </StackedRow>
            )}
          </SettingsCard>

          <SettingsCard title="Options">
            <SwitchRow
              label="Task is active"
              description="Turn this off to pause the schedule without deleting the task."
              checked={enabled}
              onChange={setEnabled}
            />
            <StackedRow
              label="If the previous run has not finished"
              description="Long tasks can still be running when the next one is due. This decides what happens."
            >
              <div className="grid gap-2 sm:grid-cols-3">
                {OVERLAP_OPTIONS.map(({ value, label, summary }) => (
                  <ChoiceCard
                    key={value}
                    ariaLabel={label}
                    title={label}
                    summary={summary}
                    selected={overlapPolicy === value}
                    onSelect={() => setOverlapPolicy(value)}
                  />
                ))}
              </div>
            </StackedRow>
          </SettingsCard>

          {error && (
            <div role="alert">
              <Note tone="danger" icon={AlertCircle}>{error}</Note>
            </div>
          )}
        </div>

      <footer className="st-divider-t flex shrink-0 flex-wrap items-center justify-between gap-2 px-5 py-3.5">
        {confirmDiscard ? (
          <DiscardConfirmBar
            message="Close and lose your changes to this task?"
            keepEditingRef={keepEditingRef}
            onKeepEditing={keepEditing}
            onDiscard={onClose}
          />
        ) : (
          <>
            <div>
              {task && (
                <button type="button" onClick={runNow} disabled={saving} className="st-btn st-btn-secondary">
                  <Play size={13} />
                  {checkingRun ? 'Check run' : 'Run now'}
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={requestClose} className="st-btn st-btn-ghost">
                Cancel
              </button>
              <button type="button" onClick={save} disabled={!canSave} className="st-btn st-btn-primary">
                {saving ? 'Saving…' : task ? 'Update task' : 'Create task'}
              </button>
            </div>
          </>
        )}
      </footer>
    </DialogShell>
  )
}

function toZonedDateTimeInput(value?: string, timeZone?: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(date)
      const partValue = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value
      const year = partValue('year')
      const month = partValue('month')
      const day = partValue('day')
      const hour = partValue('hour')
      const minute = partValue('minute')
      if (year && month && day && hour && minute) {
        return `${year}-${month}-${day}T${hour}:${minute}`
      }
    } catch {
      // Invalid IANA timezone falls back to browser-local offset.
    }
  }
  const offset = date.getTimezoneOffset() * 60_000
  return new Date(date.getTime() - offset).toISOString().slice(0, 16)
}

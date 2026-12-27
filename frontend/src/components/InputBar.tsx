import { type ClipboardEvent, KeyboardEvent, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Icon, Spinner, type IconName } from './ui/Icon'
import type { QueuedMessage } from '../hooks/useChat'
import type { UserInputRequest } from '../lib/api/chatStream'
import { useVoiceRecorder } from '../hooks/useVoiceRecorder'
import { useConnectedConnectorCommands } from '../hooks/useConnectedConnectorCommands'
import { useSkillCommands } from '../hooks/useSkillCommands'
import { removeSlash, slashAt } from '../lib/slashCommand'
import { insertMention, mentionAt, useFileMentions } from '../hooks/useFileMentions'
import { toolLimitLabel } from '../lib/modelSelection'
import { fetchContextUsage } from '../lib/api/conversations'
import { uploadAttachment } from '../lib/api/uploads'
import type { AgentSettings, ContextUsage, ModelOptions, UploadedAttachment } from '../lib/api/types'
import { ComposerAttachment, QueuedMessages } from './ComposerQueue'
import { ComposerInput, type ComposerConnector } from './ComposerInput'
import { ConnectorIcon } from './ConnectorIcon'
import { ContextUsageBar } from './ContextUsageBar'
import { Dropdown } from './Dropdown'
import { ModelPicker } from './ModelPicker'
import { WorkspacePicker } from './WorkspacePicker'

type ApprovalMode = AgentSettings['permissions']['mode']
type ModelSelection = Pick<AgentSettings['llm'], 'provider' | 'model_name' | 'reasoning_effort'>

const APPROVAL_OPTIONS: Array<{ value: ApprovalMode; label: string; dotClassName: string }> = [
  { value: 'default', label: 'Default', dotClassName: 'st-dot st-dot-ok' },
  { value: 'full_access', label: 'Full Access', dotClassName: 'st-dot st-dot-danger' },
  { value: 'auto_review', label: 'Auto Review', dotClassName: 'st-dot st-dot-info' },
  { value: 'custom', label: 'Custom', dotClassName: 'st-dot st-dot-warn' },
]
const WAVEFORM_RATIOS = [0.35, 0.65, 0.9, 1, 0.85, 0.55, 0.75, 0.45, 0.95, 0.6]
interface SlashCommand { command: string; label: string; description: string; providerId?: string; skill?: string }
const SLASH_COMMANDS: SlashCommand[] = [
  {
    command: '/compact',
    label: 'Compact context',
    description: 'Summarize this chat and use it as future context.',
  },
]

/** "Use the living-ink skill and the GitHub connector to …": names what the user picked in the menu. */
function withSelections(selected: ComposerConnector[], task: string): string {
  const names = (items: string[], noun: string) => items.length
    ? [`the ${items.join(' and ')} ${noun}${items.length > 1 ? 's' : ''}`] : []
  const parts = [
    ...names(selected.flatMap((item) => item.skill ?? []), 'skill'),
    ...names(selected.filter((item) => !item.skill).map((item) => item.label), 'connector'),
  ]
  return parts.length ? `Use ${parts.join(' and ')} to ${task}` : task
}

interface Props {
  workspaceDir?: string
  workspaceIsDefault?: boolean
  onWorkspaceChange?: (path: string) => Promise<void>
  onSend: (text: string, attachments?: UploadedAttachment[]) => void
  onSteer?: (text: string, attachments?: UploadedAttachment[], inputRequestId?: string) => Promise<void>
  inputRequest?: UserInputRequest
  steeringConversationId?: string | null
  queued?: QueuedMessage[]
  queuePaused?: boolean
  onQueue?: (text: string, attachments?: UploadedAttachment[]) => void
  onRemoveQueued?: (id: string) => void
  onSendQueuedNow?: (id: string) => void
  onStop: () => void
  runControl?: 'pause' | 'resume' | 'pausing' | 'starting'
  onRunControl?: () => Promise<void>
  isStreaming: boolean
  conversationId: string | null
  contextRefreshKey: number
  usageRefreshKey?: number
  disabled?: boolean
  disabledReason?: string
  /** Why this chat can't take a new message now. The draft stays in the box. */
  sendBlockedReason?: string
  approvalMode: ApprovalMode
  modelSelection: ModelSelection
  modelOptions: ModelOptions
  modelCatalogLoading?: boolean
  onRetryModelCatalog?: () => void
  modelSelectionDisabled?: boolean
  modelSelectionError?: string
  onModelSelectionChange: (selection: ModelSelection) => void
  focusRequestKey?: number
  approvalModeDisabled?: boolean
  onApprovalModeChange: (mode: ApprovalMode) => void
  centered?: boolean
  draftFill?: { text: string; key: number } | null
}

export function InputBar({
  workspaceDir = '',
  workspaceIsDefault,
  onWorkspaceChange,
  onSend,
  onSteer,
  inputRequest,
  steeringConversationId,
  queued = [],
  queuePaused = false,
  onQueue,
  onRemoveQueued,
  onSendQueuedNow,
  onStop,
  runControl,
  onRunControl,
  isStreaming,
  conversationId,
  contextRefreshKey,
  usageRefreshKey = 0,
  disabled,
  disabledReason,
  sendBlockedReason,
  approvalMode,
  modelSelection,
  modelOptions,
  modelCatalogLoading = false,
  onRetryModelCatalog,
  modelSelectionDisabled,
  modelSelectionError,
  onModelSelectionChange,
  focusRequestKey = 0,
  approvalModeDisabled,
  onApprovalModeChange,
  centered = false,
  draftFill = null,
}: Props) {
  const [value, setValue] = useState('')
  const [selectedConnectors, setSelectedConnectors] = useState<ComposerConnector[]>([])
  const [slashDismissed, setSlashDismissed] = useState<number | null>(null)
  const [slashIndex, setSlashIndex] = useState(0)
  const slashId = useId()
  const [caret, setCaret] = useState(0)
  const [mentionIndex, setMentionIndex] = useState(0)
  const [mentionDismissed, setMentionDismissed] = useState<number | null>(null)
  const mentionId = useId()
  const questionId = useId()
  const [runControlPending, setRunControlPending] = useState(false)
  const [runControlError, setRunControlError] = useState('')
  const [selectedFiles, setSelectedFiles] = useState<File[]>([])
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [contextUsage, setContextUsage] = useState<ContextUsage | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const previousFocusRequestKeyRef = useRef(focusRequestKey)
  const lastDraftFillKeyRef = useRef<number | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const draftId = conversationId ?? steeringConversationId ?? null
  const activeDraft = useRef({ id: draftId })
  const drafts = useRef(new Map<string | null, {
    owner: typeof activeDraft.current
    value: string
    files: File[]
    connectors: ComposerConnector[]
  }>())
  const voiceDraft = useRef(activeDraft.current)

  useLayoutEffect(() => {
    const previous = activeDraft.current
    if (previous.id === draftId) return
    // The first turn binds a new chat to its server ID while the user may already be typing.
    if (previous.id === null && draftId === steeringConversationId) {
      previous.id = draftId
      return
    }
    if (value || selectedFiles.length || selectedConnectors.length) {
      drafts.current.set(previous.id, { owner: previous, value, files: selectedFiles, connectors: selectedConnectors })
    }
    activeDraft.current = { id: draftId }
    const saved = drafts.current.get(draftId)
    drafts.current.delete(draftId)
    setValue(saved?.value ?? '')
    setSelectedFiles(saved?.files ?? [])
    setSelectedConnectors(saved?.connectors ?? [])
    setUploading(false)
    setUploadError('')
    setSlashDismissed(null)
    setSlashIndex(0)
    if (fileInputRef.current) fileInputRef.current.value = ''
    if (textareaRef.current) textareaRef.current.style.height = 'auto'
  }, [draftId, steeringConversationId, value, selectedFiles, selectedConnectors])

  const handleInput = useCallback(() => {
    if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content')) return
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`
  }, [])

  const focusAndResizeTextarea = useCallback((caret?: number) => {
    window.setTimeout(() => {
      textareaRef.current?.focus()
      if (caret !== undefined) textareaRef.current?.setSelectionRange(caret, caret)
      handleInput()
    }, 0)
  }, [handleInput])

  const appendVoiceTranscript = useCallback((transcript: string) => {
    if (voiceDraft.current !== activeDraft.current) return
    const text = transcript.trim()
    if (!text) return
    setValue((current) => {
      const trimmed = current.trimEnd()
      return trimmed ? `${trimmed} ${text}` : text
    })
    focusAndResizeTextarea()
  }, [focusAndResizeTextarea])

  const { recording, transcribing, voiceLevel, startVoiceInput, stopVoiceInput } = useVoiceRecorder({
    onTranscript: appendVoiceTranscript,
    onError: (error) => { if (voiceDraft.current === activeDraft.current) setUploadError(error) },
  })

  const selectedModelAvailable = !modelCatalogLoading
    && modelOptions.providers.find((connection) => connection.id === modelSelection.provider)?.available !== false
  const settingsSaving = modelSelectionDisabled || approvalModeDisabled
  const canSteer = Boolean(isStreaming && onSteer && steeringConversationId)
  const handoff = inputRequest?.kind === 'handoff'
  const canQueue = Boolean(isStreaming && onQueue && !inputRequest)
  const hasDraft = Boolean(value.trim() || selectedFiles.length)
  const runLabel = runControl === 'resume' ? 'Continue execution'
    : runControl === 'pausing' ? 'Pausing safely'
    : runControl === 'starting' ? 'Starting execution'
    : 'Pause execution'
  const runBusy = runControlPending || runControl === 'pausing' || runControl === 'starting'
  const placeholder = disabled && disabledReason
    ? disabledReason
    : handoff ? 'Finish this step in Chrome'
    : inputRequest ? 'Reply to continue…'
    : isStreaming
      ? canQueue ? 'Enter to steer · Tab to queue · Shift+Enter for newline' : 'Enter to steer · Shift+Enter for newline'
      : runControl === 'resume' ? 'Paused · Enter to send a new message'
      : 'Ask anything…'
  const slashToken = isStreaming || disabled || uploading || recording ? null : slashAt(value, caret)
  // A message that is only a command, or a command typed into the rest of a message.
  const slashOnly = slashToken?.start === 0 && slashToken.query.length + 1 === value.length
  const slashOpen = slashToken !== null && slashToken.start !== slashDismissed
  const connectedApps = useConnectedConnectorCommands(slashOpen)
  const skills = useSkillCommands(slashOpen)
  const selectable: SlashCommand[] = [...connectedApps.commands, ...skills.commands]
  const slashQuery = slashToken?.query ?? ''
  const slashCommandMatches = slashOpen
    ? [...(slashOnly ? SLASH_COMMANDS : []), ...selectable].filter((item) => {
      const command = item.command.slice(1).toLowerCase()
      const label = item.label.toLowerCase()
      return command.startsWith(slashQuery)
        || (slashOnly ? label.includes(slashQuery) : label.split(/\s+/).some((word) => word.startsWith(slashQuery)))
    })
    : []
  // Inside a message, text such as "/usr" that matches nothing is just text.
  const showSlashCommands = slashOpen && !settingsSaving && (slashOnly || slashCommandMatches.length > 0)
  const typedMention = disabled || uploading || recording || handoff || (isStreaming && !canSteer) ? null : mentionAt(value, caret)
  const mention = typedMention && typedMention.start !== mentionDismissed ? typedMention : null
  const mentionFiles = useFileMentions(mention ? mention.query : null, workspaceDir)
  const activeMentionIndex = Math.min(mentionIndex, Math.max(0, mentionFiles.files.length - 1))
  const toolLimit = toolLimitLabel(modelSelection, modelOptions)
  const chatOnly = toolLimit === 'chat only'
  const activeSlashIndex = Math.min(slashIndex, Math.max(0, slashCommandMatches.length - 1))

  useEffect(() => {
    if (showSlashCommands) document.getElementById(`${slashId}-${activeSlashIndex}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [showSlashCommands, slashId, activeSlashIndex])

  useEffect(() => {
    if (mention) document.getElementById(`${mentionId}-${activeMentionIndex}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [mention, mentionId, activeMentionIndex])
  // Leaving a mention forgets that its list was closed.
  useEffect(() => {
    if (!typedMention && mentionDismissed !== null) setMentionDismissed(null)
  }, [typedMention, mentionDismissed])
  useEffect(() => {
    if (!slashToken && slashDismissed !== null) setSlashDismissed(null)
  }, [slashToken, slashDismissed])

  useEffect(() => {
    if (!draftFill || lastDraftFillKeyRef.current === draftFill.key) return
    lastDraftFillKeyRef.current = draftFill.key
    // Insert after the selection so choosing a suggestion never erases a draft.
    const end = textareaRef.current?.selectionEnd ?? value.length
    const before = value.slice(0, end)
    const after = value.slice(end)
    const inserted = before + (before && !before.endsWith('\n') ? '\n' : '') + draftFill.text
    setValue(inserted + (after && !after.startsWith('\n') ? '\n' : '') + after)
    setCaret(inserted.length)
    focusAndResizeTextarea(inserted.length)
  }, [draftFill, focusAndResizeTextarea, value])

  useEffect(() => {
    if (previousFocusRequestKeyRef.current === focusRequestKey) return
    const textarea = textareaRef.current
    // Keep the request pending while uploads/startup or voice input hide or disable it.
    if (!textarea || textarea.disabled) return
    textarea.focus()
    if (document.activeElement === textarea) previousFocusRequestKeyRef.current = focusRequestKey
  }, [focusRequestKey, disabled, uploading, recording])

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    if (!conversationId) {
      setContextUsage(null)
      return
    }
    if (isStreaming) {
      return () => {
        cancelled = true
        controller.abort()
      }
    }
    setContextUsage(null)
    const loadUsage = async () => {
      try {
        const usage = await fetchContextUsage(conversationId, controller.signal)
        if (!cancelled) setContextUsage(usage)
      } catch {
        if (!cancelled) setContextUsage(null)
      }
    }
    void loadUsage()
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [conversationId, contextRefreshKey, isStreaming, usageRefreshKey])

  // Queueing holds the message until the running turn ends, instead of steering it.
  const handleSend = async (queue = false) => {
    if (handoff) return
    const trimmed = value.trim()
    const connector = selectable.find((item) => trimmed === item.command || trimmed.startsWith(`${item.command} `))
    if (connector && trimmed === connector.command) {
      selectCommand(connector)
      return
    }
    const task = (connector ? trimmed.slice(connector.command.length).trim() : trimmed)
      || (selectedFiles.length ? 'Please review the attached file(s).' : '')
    const message = task && withSelections(connector ? withCommand(selectedConnectors, connector) : selectedConnectors, task)
    const queueing = queue && canQueue
    if (!message || !selectedModelAvailable || settingsSaving || (isStreaming && !canSteer && !queueing) || disabled || uploading || recording || transcribing) return
    if (sendBlockedReason && !isStreaming) {
      setUploadError(sendBlockedReason)
      return
    }
    const owner = activeDraft.current
    setUploadError('')
    setUploading(true)
    try {
      const attachments = selectedFiles.length
        ? await Promise.all(selectedFiles.map((file) => uploadAttachment(file, isStreaming ? steeringConversationId ?? conversationId : conversationId)))
        : []
      if (owner !== activeDraft.current) return
      if (inputRequest && onSteer) await onSteer(message, attachments, inputRequest.request_id)
      else if (queueing && onQueue) onQueue(message, attachments)
      else if (isStreaming && onSteer) await onSteer(message, attachments)
      else onSend(message, attachments)
      if (owner !== activeDraft.current) {
        if (drafts.current.get(owner.id)?.owner === owner) drafts.current.delete(owner.id)
        return
      }
      setValue('')
      setSelectedConnectors([])
      setSelectedFiles([])
      if (fileInputRef.current) fileInputRef.current.value = ''
      if (textareaRef.current) textareaRef.current.style.height = 'auto'
    } catch (error) {
      if (owner === activeDraft.current) setUploadError(error instanceof Error ? error.message : 'Upload failed')
    } finally {
      if (owner === activeDraft.current) setUploading(false)
    }
  }

  // Enter can come before the models have loaded, right after Monaw starts. Keep that request instead of
  // dropping it, and send once they have, unless the text or the chat changed in between.
  const [pendingSend, setPendingSend] = useState<{ owner: object; value: string } | null>(null)
  const sendIsPending = pendingSend !== null && pendingSend.owner === activeDraft.current && pendingSend.value === value
  useEffect(() => {
    if (modelCatalogLoading || !pendingSend) return
    setPendingSend(null)
    if (sendIsPending) void handleSend()
  })

  // Keep the existing draft. A private step sends only a fixed acknowledgement.
  const confirmHandoff = async () => {
    if (!handoff || !canSteer || !onSteer || uploading || disabled) return
    const owner = activeDraft.current
    setUploadError('')
    setUploading(true)
    try {
      await onSteer('Done in Chrome', [], inputRequest.request_id)
    } catch (error) {
      if (owner === activeDraft.current) setUploadError(error instanceof Error ? error.message : 'Could not confirm this step.')
    } finally {
      if (owner === activeDraft.current) setUploading(false)
    }
  }

  const withCommand = (current: ComposerConnector[], item: SlashCommand): ComposerConnector[] => {
    const providerId = item.skill ? `skill:${item.skill}` : item.providerId ?? ''
    return current.some((selected) => selected.providerId === providerId)
      ? current : [...current, { providerId, label: item.label, ...(item.skill ? { skill: item.skill } : {}) }]
  }

  const selectCommand = (item: SlashCommand, task = '', nextCaret = task.length) => {
    setSelectedConnectors((current) => withCommand(current, item))
    setValue(task)
    setCaret(nextCaret)
    focusAndResizeTextarea(nextCaret)
  }

  const removeConnector = (providerId: string) => {
    setSelectedConnectors((current) => current.filter((item) => item.providerId !== providerId))
    focusAndResizeTextarea()
  }

  const chooseMention = (path: string) => {
    if (!mention) return
    const next = insertMention(value, mention, path)
    setValue(next.text)
    setCaret(next.caret)
    focusAndResizeTextarea(next.caret)
  }

  const chooseSlashCommand = (item: SlashCommand, submit = false) => {
    if (item.providerId || item.skill) {
      const rest = slashToken ? removeSlash(value, slashToken) : { text: '', caret: 0 }
      selectCommand(item, rest.text, rest.caret)
      return
    }
    const { command } = item
    setValue(command)
    focusAndResizeTextarea()
    if (submit) {
      window.setTimeout(() => {
        void handleSendCommand(command)
      }, 0)
    }
  }

  const handleSendCommand = async (command: string) => {
    if (settingsSaving || isStreaming || disabled || uploading || recording || transcribing) return
    setUploadError('')
    if (!selectedModelAvailable) return
    if (sendBlockedReason) {
      setUploadError(sendBlockedReason)
      return
    }
    onSend(command, [])
    setValue('')
    setSelectedFiles([])
    if (fileInputRef.current) fileInputRef.current.value = ''
    if (textareaRef.current) textareaRef.current.style.height = 'auto'
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Backspace' && !value && selectedConnectors.length && !disabled && !uploading) {
      e.preventDefault()
      removeConnector(selectedConnectors[selectedConnectors.length - 1].providerId)
      return
    }
    if (mention && !e.shiftKey && (e.key === 'Enter' || e.key === 'Tab') && mentionFiles.loading) {
      e.preventDefault() // the list still shows the previous letters
      return
    }
    if (mention && mentionFiles.files[0]) {
      const count = mentionFiles.files.length
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setMentionIndex((activeMentionIndex + (e.key === 'ArrowDown' ? 1 : -1) + count) % count)
        return
      }
      if (!e.shiftKey && (e.key === 'Tab' || e.key === 'Enter')) {
        e.preventDefault()
        chooseMention(mentionFiles.files[activeMentionIndex].path)
        return
      }
    }
    if (mention && e.key === 'Escape') {
      e.preventDefault()
      setMentionDismissed(mention.start)
      return
    }
    if (showSlashCommands && slashCommandMatches[0]) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setSlashIndex((activeSlashIndex + (e.key === 'ArrowDown' ? 1 : -1) + slashCommandMatches.length) % slashCommandMatches.length)
        return
      }
      if (!e.shiftKey && (e.key === 'Tab' || e.key === 'Enter')) {
        e.preventDefault()
        chooseSlashCommand(slashCommandMatches[activeSlashIndex], e.key === 'Enter')
        return
      }
    }
    if (showSlashCommands && slashToken && e.key === 'Escape') {
      e.preventDefault()
      setSlashDismissed(slashToken.start)
      return
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (modelCatalogLoading && hasDraft && !isStreaming) setPendingSend({ owner: activeDraft.current, value })
      else void handleSend()
      return
    }
    if (e.key === 'Tab' && !e.shiftKey && canQueue && (value.trim() || selectedFiles.length)) {
      e.preventDefault()
      void handleSend(true)
    }
  }

  const editQueued = (item: QueuedMessage) => {
    onRemoveQueued?.(item.id)
    setValue((current) => (current.trim() ? `${current.trimEnd()}\n${item.text}` : item.text))
    focusAndResizeTextarea()
  }

  const addFiles = (files: FileList | File[] | null) => {
    if (!files?.length) return
    setUploadError('')
    setSelectedFiles((current) => [...current, ...Array.from(files)].slice(0, 8))
  }

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    // Files and items describe the same clipboard payload. Prefer the file list
    // and only use items as a fallback so images aren't attached twice.
    const files = Array.from(event.clipboardData.files)
    if (!files.length) {
      for (const item of Array.from(event.clipboardData.items)) {
        if (item.kind !== 'file') continue
        const file = item.getAsFile()
        if (file) files.push(file)
      }
    }
    if (!files.length) return
    event.preventDefault()
    if (handoff || (isStreaming && !canSteer) || disabled || uploading || recording || transcribing) return
    addFiles(files)
  }

  const removeFile = (index: number) => {
    setSelectedFiles((current) => current.filter((_, itemIndex) => itemIndex !== index))
  }

  const toggleVoiceRecording = async () => {
    if (recording) {
      stopVoiceInput()
      return
    }
    if (isStreaming || disabled || uploading || transcribing) return
    setUploadError('')
    voiceDraft.current = activeDraft.current
    await startVoiceInput()
  }

  const permissionIconName: IconName = approvalMode === 'full_access' ? 'warning' : 'shield'
  return (
    <footer
      className="composer-footer"
      style={centered ? { paddingBlock: 'var(--space-1)', background: 'transparent' } : undefined}
    >
      <div className="chat-composer-container">
        {!conversationId && !isStreaming && onWorkspaceChange && (
          <WorkspacePicker value={workspaceDir} isDefault={workspaceIsDefault} disabled={disabled} centered={centered} onChange={onWorkspaceChange} />
        )}
        {/* Unified dock panel */}
        <div className={`chat-composer-shell ${centered ? 'chat-composer-shell--centered' : ''}`}>
          {showSlashCommands && (
            <div className="composer-slash-menu">
              <div id={slashId} role="listbox" aria-label="Chat commands">
              {slashCommandMatches.map((item, index) => (
                <button
                  key={`${item.skill ? 'skill' : 'command'}:${item.command}`}
                  id={`${slashId}-${index}`}
                  role="option"
                  aria-selected={index === activeSlashIndex}
                  tabIndex={-1}
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => chooseSlashCommand(item, true)}
                  className="composer-slash-item"
                >
                  <span className="chat-starter-icon">
                    {item.providerId ? <ConnectorIcon providerId={item.providerId} /> : <Icon name={item.skill ? 'plugin' : 'terminal'} size={13} />}
                  </span>
                  <span className="ui-min-w-0 ui-flex-1">
                    <span className="ui-block ui-text-s ui-ink">{item.label} <span className="ui-mono ui-ink-2">{item.command}</span></span>
                    <span className="ui-block ui-truncate ui-text-s ui-ink-2">{item.description}</span>
                  </span>
                  {index === activeSlashIndex && <span aria-hidden="true" className="st-badge">Enter</span>}
                </button>
              ))}
              </div>
              {(connectedApps.loading || skills.loading) && <p role="status" className="ui-px-3 ui-py-2 ui-text-s ui-ink-2">Loading skills and connected apps…</p>}
              {[connectedApps, skills].map((source) => source.error && (
                <div key={source.error} role="status" className="ui-px-3 ui-py-2 ui-text-s ui-ink-2 ui-flex ui-center ui-gap-2">
                  <span>{source.error}</span>
                  <button type="button" className="st-btn st-btn-ghost" onClick={source.retry}>Retry</button>
                </div>
              ))}
              {toolLimit && skills.commands.length > 0 && <p className="ui-px-3 ui-py-2 ui-text-s ui-ink-2">{chatOnly ? 'This model can only chat, so it cannot use skills or apps.' : 'This model has only the essential tools, so it cannot use skills or apps.'}</p>}
              {(!slashQuery || slashCommandMatches.length === 0) && !connectedApps.loading && !connectedApps.error && connectedApps.commands.length === 0 && <p className="ui-px-3 ui-py-2 ui-text-s ui-ink-2">No connected apps ready. Connect apps in Settings → Tools.</p>}
              {!connectedApps.loading && !connectedApps.error && connectedApps.commands.length > 0 && slashCommandMatches.length === 0 && <p className="ui-px-3 ui-py-2 ui-text-s ui-ink-2">No matching commands.</p>}
            </div>
          )}
          {mention && (
            <div className="composer-slash-menu">
              <div id={mentionId} role="listbox" aria-label="Project files">
                {mentionFiles.files.map((file, index) => (
                  <button key={file.path} id={`${mentionId}-${index}`} role="option" aria-selected={index === activeMentionIndex}
                    tabIndex={-1} type="button" className="composer-slash-item composer-file-item" title={file.path}
                    onMouseDown={(event) => event.preventDefault()} onClick={() => chooseMention(file.path)}>
                    <Icon name={file.folder ? 'folder' : 'file'} size={14} className="ui-shrink-0" />
                    <span className="ui-text-s ui-ink ui-shrink-0">{file.path.split('/').pop()}</span>
                    <span className="ui-min-w-0 ui-truncate ui-text-s ui-ink-2">{file.path.split('/').slice(0, -1).join('/')}</span>
                  </button>
                ))}
              </div>
              {mentionFiles.loading && mentionFiles.files.length === 0 && <p role="status" className="ui-px-3 ui-py-2 ui-text-s ui-ink-2">Loading files…</p>}
              {mentionFiles.error && <p role="status" className="ui-px-3 ui-py-2 ui-text-s ui-ink-2">{mentionFiles.error}</p>}
              {!mentionFiles.loading && !mentionFiles.error && mentionFiles.files.length === 0 && (
                <p role="status" className="ui-px-3 ui-py-2 ui-text-s ui-ink-2">{mention.query ? 'No matching files in this folder.' : 'This working folder is empty.'}</p>
              )}
              {!mentionFiles.complete && <p className="ui-px-3 ui-py-2 ui-text-s ui-ink-2">This folder is large, so not every file is listed.</p>}
              {chatOnly && <p className="ui-px-3 ui-py-2 ui-text-s ui-ink-2">This model can only chat and cannot open files. Attach the file instead.</p>}
            </div>
          )}
          {queued.length > 0 && onRemoveQueued && onSendQueuedNow && (
            <QueuedMessages items={queued} paused={queuePaused} isStreaming={isStreaming}
              onEdit={editQueued} onRemove={onRemoveQueued} onSendNow={onSendQueuedNow} />
          )}
          {inputRequest && (
            <div role="status" aria-label="Needs your input" className="composer-question">
              <p className="ui-text-s ui-font-medium ui-accent-text">Needs your input</p>
              <p id={questionId} className="composer-question-text">{inputRequest.question}</p>
              {handoff && (
                <p className="ui-text-s ui-ink-2">
                  Complete this step in Chrome. Keep passwords and verification codes out of chat.
                </p>
              )}
            </div>
          )}
          {selectedFiles.length > 0 && (
            <div className="ui-flex ui-wrap ui-center ui-gap-2 ui-px-4" style={{ paddingTop: 'var(--space-3)' }} role="group" aria-label="Attachments">
              {selectedFiles.map((file, index) => (
                <ComposerAttachment
                  key={`${file.name}-${file.size}-${index}`}
                  file={file}
                  onRemove={() => removeFile(index)}
                  disabled={uploading}
                />
              ))}
            </div>
          )}
          {/* Textarea / waveform row */}
          <div className="composer-input-wrap">
            <input
              ref={fileInputRef}
              type="file"
              disabled={handoff}
              multiple
              className="ui-hidden"
              accept="image/*,.pdf,.txt,.md,.csv,.json,.docx,.xlsx"
              onChange={(event) => addFiles(event.target.files)}
            />
            {recording ? (
              <div className="ui-flex ui-center ui-gap-3" style={{ minHeight: '2.25rem' }}>
                {/* Live waveform bars */}
                <div className="voice-waveform">
                  {WAVEFORM_RATIOS.map((ratio, i) => (
                    <span
                      key={i}
                      className="voice-waveform-bar"
                      style={{ height: Math.max(2, Math.round((voiceLevel > 0.04 ? voiceLevel : 0.14) * ratio * 18 + 2)) }}
                    />
                  ))}
                </div>
                <span className="ui-text-control ui-ink-2">
                  {voiceLevel > 0.04 ? 'Listening…' : 'Recording…'}
                </span>
              </div>
            ) : (
              <ComposerInput
                ref={textareaRef}
                connectors={selectedConnectors}
                onRemoveConnector={removeConnector}
                value={value}
                onChange={(e) => {
                  const text = e.target.value
                  setCaret(e.target.selectionStart ?? text.length)
                  setMentionIndex(0)
                  const connector = selectable.find((item) => text.startsWith(`${item.command} `))
                  if (connector) selectCommand(connector, text.slice(connector.command.length).trimStart())
                  else { setValue(text); setSlashIndex(0); if (slashDismissed === 0) setSlashDismissed(null) }
                }}
                onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                onInput={handleInput}
                aria-label="Message"
                aria-describedby={inputRequest ? questionId : undefined}
                aria-autocomplete="list"
                aria-controls={showSlashCommands ? slashId : mention ? mentionId : undefined}
                aria-activedescendant={showSlashCommands && slashCommandMatches.length > 0 ? `${slashId}-${activeSlashIndex}`
                  : mention && mentionFiles.files.length > 0 ? `${mentionId}-${activeMentionIndex}` : undefined}
                placeholder={selectedConnectors.length && !disabled && !isStreaming ? 'What would you like to do?' : placeholder}
                rows={1}
                disabled={disabled || uploading || handoff}
              />
            )}
          </div>

          {(uploadError || (!recording && transcribing)) && (
            <div className="ui-mt-2 ui-flex ui-wrap ui-center ui-gap-2 ui-border-t ui-px-3" style={{ paddingTop: 'var(--space-2)' }}>
              {!recording && transcribing && (
                <span className="st-badge st-badge-accent">
                  <Spinner size={11} />
                  Transcribing voice...
                </span>
              )}
              {uploadError && <span role="alert" className="ui-text-s ui-danger-text">{uploadError}</span>}
            </div>
          )}

          {/* Bottom action row */}
          <div className="composer-actions-row">
            <div className="ui-flex ui-center ui-gap-1">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={handoff || (isStreaming && !canSteer) || disabled || uploading || recording || transcribing}
                className="chat-icon-btn"
                aria-label="Attach files"
                title="Attach files or paste images and files into the message"
              >
                <Icon name="attach" size={15} />
              </button>

              <button
                type="button"
                onClick={() => { void toggleVoiceRecording() }}
                disabled={isStreaming || disabled || uploading || (!recording && transcribing)}
                className={recording ? 'chat-icon-btn chat-icon-btn--recording' : 'chat-icon-btn'}
                aria-label={recording ? 'Stop voice input' : 'Start voice input'}
                title={recording ? 'Stop voice input' : 'Start voice input'}
              >
                {transcribing ? <Spinner size={15} /> : recording ? <Icon name="stop" size={12} /> : <Icon name="microphone" size={15} />}
              </button>

              {/* Permission dropdown */}
              <Dropdown<ApprovalMode>
                ariaLabel="Permission mode"
                className={`permission-mode--${approvalMode}`}
                value={approvalMode}
                options={APPROVAL_OPTIONS}
                onChange={onApprovalModeChange}
                disabled={approvalModeDisabled}
                size="sm"
                icon={<Icon name={permissionIconName} size={12} className="ui-shrink-0" />}
              />
            </div>

            <div className="ui-flex ui-min-w-0 ui-center ui-justify-end ui-gap-1">
              {!recording && (
                <ModelPicker value={modelSelection} catalog={modelOptions} onChange={onModelSelectionChange}
                  disabled={modelSelectionDisabled} loading={modelCatalogLoading} onRetry={onRetryModelCatalog} compact />
              )}

              {/* Context usage ring */}
              <ContextUsageBar
                usage={contextUsage}
                onCompact={() => { void handleSendCommand('/compact') }}
                compactDisabled={settingsSaving || isStreaming || disabled || uploading || recording || transcribing || !selectedModelAvailable}
              />

              {canQueue && hasDraft && (
                <button
                  type="button"
                  onClick={() => { void handleSend(true) }}
                  disabled={!selectedModelAvailable || settingsSaving || disabled || uploading || recording || transcribing}
                  className="chat-icon-btn"
                  aria-label="Queue message"
                  title="Queue: send after this reply ends (Tab)"
                >
                  <Icon name="add" size={15} />
                </button>
              )}
              {isStreaming && (
                <button type="button" onClick={onStop} aria-label="Stop response" title="Stop response"
                  className="chat-icon-btn">
                  <Icon name="stop" size={12} />
                </button>
              )}
              {/* A paused task can be continued, or left for the message just typed. */}
              {runControl === 'resume' && !runBusy && !isStreaming && !inputRequest && !handoff && hasDraft && (
                <button
                  type="button"
                  onClick={() => { void handleSend() }}
                  disabled={!selectedModelAvailable || settingsSaving || disabled || uploading || recording || transcribing}
                  className="chat-icon-btn"
                  aria-label="Send message"
                  title="Send message"
                >
                  <Icon name="arrow-up" size={15} />
                </button>
              )}
              {/* Keep the primary action in one place. Enter steers while work runs. */}
              {handoff ? (
                <button type="button" onClick={() => { void confirmHandoff() }}
                  disabled={!canSteer || disabled || uploading}
                  className="primary-button ui-shrink-0">
                  {uploading && <Spinner size={14} />}
                  Done in Chrome
                </button>
              ) : runControl && !inputRequest ? (
                <button
                  type="button"
                  disabled={runBusy || !onRunControl}
                  aria-label={runLabel}
                  title={runLabel}
                  onClick={() => {
                    if (!onRunControl || runBusy) return
                    setRunControlPending(true)
                    setRunControlError('')
                    void onRunControl().catch((error: unknown) => setRunControlError(error instanceof Error ? error.message : 'Execution control failed.')).finally(() => setRunControlPending(false))
                  }}
                  className="primary-button ui-shrink-0"
                  style={{ width: 'var(--control)', padding: 0 }}
                >
                  {runBusy ? <Spinner size={15} /> : runControl === 'resume'
                    ? <Icon name="play" size={15} /> : <Icon name="pause" size={15} />}
                </button>
              ) : (!isStreaming || inputRequest) && (
                <button
                  type="button"
                  onClick={() => { void handleSend() }}
                  disabled={!hasDraft || !selectedModelAvailable || settingsSaving || (isStreaming && !canSteer) || disabled || uploading || recording || transcribing}
                  className="primary-button ui-shrink-0"
                  style={{ width: 'var(--control)', padding: 0 }}
                  aria-label={inputRequest ? 'Reply to continue' : 'Send message'}
                  title={inputRequest ? 'Reply to continue' : 'Send message'}
                >
                  {uploading ? <Spinner size={15} /> : <Icon name="arrow-up" size={15} />}
                </button>
              )}
            </div>
          </div>
          {modelCatalogLoading && sendIsPending && (
            <div role="status" className="ui-px-4 ui-text-s ui-ink-2" style={{ paddingBottom: 'var(--space-2)' }}>Sending when your models have loaded…</div>
          )}
          {modelSelectionError && <div role="alert" className="ui-px-4 ui-text-s ui-danger-text" style={{ paddingBottom: 'var(--space-2)' }}>{modelSelectionError}</div>}
          {runControlError && <div role="alert" className="ui-px-4 ui-text-s ui-danger-text" style={{ paddingBottom: 'var(--space-2)' }}>{runControlError}</div>}
        </div>
      </div>
    </footer>
  )
}

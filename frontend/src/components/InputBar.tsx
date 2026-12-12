import { type ClipboardEvent, KeyboardEvent, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, ListPlus, Loader2, Mic, Paperclip, Pause, Play, ShieldAlert, ShieldCheck, ShieldHalf, Square, Terminal } from 'lucide-react'
import type { QueuedMessage } from '../hooks/useChat'
import type { UserInputRequest } from '../lib/api/chatStream'
import { useVoiceRecorder } from '../hooks/useVoiceRecorder'
import { useConnectedConnectorCommands, type ConnectorCommand } from '../hooks/useConnectedConnectorCommands'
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
const SLASH_COMMANDS: Array<{ command: string; label: string; description: string; providerId?: string }> = [
  {
    command: '/compact',
    label: 'Compact context',
    description: 'Summarize this chat and use it as future context.',
  },
]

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
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [slashIndex, setSlashIndex] = useState(0)
  const slashId = useId()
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
    setSlashDismissed(false)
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
  const slashInput = value.startsWith('/') && !/\s/.test(value)
  const connectedApps = useConnectedConnectorCommands(slashInput && !slashDismissed && !isStreaming && !disabled)
  const slashCommands = [...SLASH_COMMANDS, ...connectedApps.commands]
  const slashQuery = slashInput
    ? value.slice(1).toLowerCase()
    : ''
  const slashCommandMatches = slashInput
    ? slashCommands.filter((item) => {
      const command = item.command.slice(1).toLowerCase()
      return command.startsWith(slashQuery) || item.label.toLowerCase().includes(slashQuery)
    })
    : []
  const showSlashCommands = slashInput && !slashDismissed && !recording && !isStreaming && !disabled && !settingsSaving
  const activeSlashIndex = Math.min(slashIndex, Math.max(0, slashCommandMatches.length - 1))

  useEffect(() => {
    if (showSlashCommands) document.getElementById(`${slashId}-${activeSlashIndex}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [showSlashCommands, slashId, activeSlashIndex])

  useEffect(() => {
    if (!draftFill || lastDraftFillKeyRef.current === draftFill.key) return
    lastDraftFillKeyRef.current = draftFill.key
    // Insert after the selection so choosing a suggestion never erases a draft.
    const end = textareaRef.current?.selectionEnd ?? value.length
    const before = value.slice(0, end)
    const after = value.slice(end)
    const inserted = before + (before && !before.endsWith('\n') ? '\n' : '') + draftFill.text
    setValue(inserted + (after && !after.startsWith('\n') ? '\n' : '') + after)
    setSlashDismissed(true)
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
    const connector = connectedApps.commands.find((item) => trimmed === item.command || trimmed.startsWith(`${item.command} `))
    if (connector && trimmed === connector.command) {
      selectConnector(connector)
      return
    }
    const task = (connector ? trimmed.slice(connector.command.length).trim() : trimmed)
      || (selectedFiles.length ? 'Please review the attached file(s).' : '')
    const connectors = connector && !selectedConnectors.some((item) => item.providerId === connector.providerId)
      ? [...selectedConnectors, connector] : selectedConnectors
    const message = task && connectors.length
      ? `Use the ${connectors.map((item) => item.label).join(' and ')} connector${connectors.length > 1 ? 's' : ''} to ${task}`
      : task
    const queueing = queue && canQueue
    if (!message || !selectedModelAvailable || settingsSaving || (isStreaming && !canSteer && !queueing) || disabled || uploading || recording || transcribing) return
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

  const selectConnector = (connector: ConnectorCommand, task = '') => {
    setSelectedConnectors((current) => current.some((item) => item.providerId === connector.providerId)
      ? current : [...current, { providerId: connector.providerId, label: connector.label }])
    setValue(task)
    setSlashDismissed(true)
    focusAndResizeTextarea()
  }

  const removeConnector = (providerId: string) => {
    setSelectedConnectors((current) => current.filter((item) => item.providerId !== providerId))
    focusAndResizeTextarea()
  }

  const chooseSlashCommand = (command: string, submit = false) => {
    const connector = connectedApps.commands.find((item) => item.command === command)
    if (connector) {
      selectConnector(connector)
      return
    }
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
    if (showSlashCommands && slashCommandMatches[0]) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setSlashIndex((activeSlashIndex + (e.key === 'ArrowDown' ? 1 : -1) + slashCommandMatches.length) % slashCommandMatches.length)
        return
      }
      if (!e.shiftKey && (e.key === 'Tab' || e.key === 'Enter')) {
        e.preventDefault()
        chooseSlashCommand(slashCommandMatches[activeSlashIndex].command, e.key === 'Enter')
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setSlashDismissed(true)
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void handleSend()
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

  const PermissionIcon = approvalMode === 'default'
    ? ShieldCheck
    : approvalMode === 'full_access'
      ? ShieldAlert
      : ShieldHalf
  return (
    <footer className={`shrink-0 ${centered ? 'bg-transparent px-4 py-1' : 'chat-composer-fade bg-transparent px-4 pb-4 pt-2'}`}>
      <div className="chat-composer-container mx-auto max-w-3xl">
        {!conversationId && !isStreaming && onWorkspaceChange && (
          <WorkspacePicker value={workspaceDir} isDefault={workspaceIsDefault} disabled={disabled} centered={centered} onChange={onWorkspaceChange} />
        )}
        {/* Unified dock panel */}
        <div className={`chat-composer-shell ${centered ? 'chat-composer-shell--centered' : ''}`}>
          {showSlashCommands && (
            <div className="panel absolute bottom-full left-0 right-0 z-30 mb-2 overflow-hidden rounded-xl border-st-border-strong p-1.5 shadow-lg">
              <div id={slashId} role="listbox" aria-label="Chat commands" className="max-h-72 overflow-y-auto">
              {slashCommandMatches.map((item, index) => (
                <button
                  key={item.command}
                  id={`${slashId}-${index}`}
                  role="option"
                  aria-selected={index === activeSlashIndex}
                  tabIndex={-1}
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => chooseSlashCommand(item.command, true)}
                  className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-accent-soft focus:bg-accent-soft focus:outline-none ${index === activeSlashIndex ? 'bg-accent-soft' : ''}`}
                >
                  <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-accent-border bg-accent-soft text-accent-light">
                    {item.providerId ? <ConnectorIcon providerId={item.providerId} /> : <Terminal size={13} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs text-st-text">{item.label} <span className="font-mono text-st-text-muted">{item.command}</span></span>
                    <span className="block truncate text-[11px] text-st-text-muted">{item.description}</span>
                  </span>
                  <span aria-hidden="true" className="rounded-md border border-accent-border bg-st-sunken px-1.5 py-0.5 text-[10px] text-st-text-faint">
                    Enter
                  </span>
                </button>
              ))}
              </div>
              {connectedApps.loading && <p role="status" className="px-3 py-2 text-xs text-st-text-muted">Loading connected apps…</p>}
              {connectedApps.error && <div role="status" className="px-3 py-2 text-xs text-st-text-muted">{connectedApps.error} <button type="button" className="underline" onClick={connectedApps.retry}>Retry</button></div>}
              {!connectedApps.loading && !connectedApps.error && connectedApps.commands.length === 0 && <p className="px-3 py-2 text-xs text-st-text-muted">No connected apps ready. Connect apps in Settings → Tools.</p>}
              {!connectedApps.loading && !connectedApps.error && connectedApps.commands.length > 0 && slashCommandMatches.length === 0 && <p className="px-3 py-2 text-xs text-st-text-muted">No matching commands.</p>}
            </div>
          )}
          {queued.length > 0 && onRemoveQueued && onSendQueuedNow && (
            <QueuedMessages items={queued} paused={queuePaused} isStreaming={isStreaming}
              onEdit={editQueued} onRemove={onRemoveQueued} onSendNow={onSendQueuedNow} />
          )}
          {selectedFiles.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 px-4 pt-3.5" role="group" aria-label="Attachments">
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
          <div className="px-4 pt-3.5">
            <input
              ref={fileInputRef}
              type="file"
              disabled={handoff}
              multiple
              className="hidden"
              accept="image/*,.pdf,.txt,.md,.csv,.json,.docx,.xlsx"
              onChange={(event) => addFiles(event.target.files)}
            />
            {recording ? (
              <div className="flex min-h-9 items-center gap-3">
                {/* Live waveform bars */}
                <div className="flex shrink-0 items-end gap-[3px]" style={{ height: 22 }}>
                  {WAVEFORM_RATIOS.map((ratio, i) => (
                    <span
                      key={i}
                      className="w-[3px] rounded-full bg-st-danger transition-all duration-75"
                      style={{ height: Math.max(2, Math.round((voiceLevel > 0.04 ? voiceLevel : 0.14) * ratio * 18 + 2)) }}
                    />
                  ))}
                </div>
                <span className="text-sm text-st-text-faint">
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
                  const connector = connectedApps.commands.find((item) => text.startsWith(`${item.command} `))
                  if (connector) selectConnector(connector, text.slice(connector.command.length).trimStart())
                  else { setValue(text); setSlashIndex(0); setSlashDismissed(false) }
                }}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                onInput={handleInput}
                aria-label="Message"
                aria-autocomplete="list"
                aria-controls={showSlashCommands ? slashId : undefined}
                aria-activedescendant={showSlashCommands && slashCommandMatches.length > 0 ? `${slashId}-${activeSlashIndex}` : undefined}
                placeholder={selectedConnectors.length && !disabled && !isStreaming ? 'What would you like to do?' : placeholder}
                rows={1}
                disabled={disabled || uploading || handoff}
              />
            )}
          </div>

          {(uploadError || (!recording && transcribing)) && (
            <div className="mx-3 mt-2 flex flex-wrap items-center gap-2 border-t border-st-border pt-2">
              {!recording && transcribing && (
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-accent-border bg-accent-soft px-2 py-1 text-[11px] text-accent-light">
                  <Loader2 size={11} className="animate-spin" />
                  Transcribing voice...
                </span>
              )}
              {uploadError && <span role="alert" className="text-[11px] text-st-danger">{uploadError}</span>}
            </div>
          )}

          {/* Bottom action row */}
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2 px-3 pb-2.5 pt-1.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={handoff || (isStreaming && !canSteer) || disabled || uploading || recording || transcribing}
                className="chat-icon-btn"
                aria-label="Attach files"
                title="Attach files or paste images and files into the message"
              >
                <Paperclip size={15} />
              </button>

              <button
                type="button"
                onClick={() => { void toggleVoiceRecording() }}
                disabled={isStreaming || disabled || uploading || (!recording && transcribing)}
                className={recording
                  ? 'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-st-danger-border bg-st-danger-soft text-st-danger outline-none transition-colors hover:border-st-danger focus-visible:ring-2 focus-visible:ring-st-focus disabled:opacity-50'
                  : 'chat-icon-btn'}
                aria-label={recording ? 'Stop voice input' : 'Start voice input'}
                title={recording ? 'Stop voice input' : 'Start voice input'}
              >
                {transcribing ? <Loader2 size={15} className="animate-spin" /> : recording ? <Square size={12} fill="currentColor" /> : <Mic size={15} />}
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
                icon={<PermissionIcon size={12} className="shrink-0" aria-hidden="true" />}
              />
            </div>

            <div className="flex min-w-0 items-center justify-end gap-1.5">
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
                  <ListPlus size={15} />
                </button>
              )}
              {isStreaming && (
                <button type="button" onClick={onStop} aria-label="Stop response" title="Stop response"
                  className="chat-icon-btn group">
                  <Square size={12} fill="currentColor" className="group-hover:text-st-danger" />
                </button>
              )}
              {/* Keep the primary action in one place. Enter steers while work runs. */}
              {handoff ? (
                <button type="button" onClick={() => { void confirmHandoff() }}
                  disabled={!canSteer || disabled || uploading}
                  className="primary-button h-8 shrink-0 rounded-lg px-2.5 text-xs font-medium">
                  {uploading && <Loader2 className="animate-spin" size={14} aria-hidden />}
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
                  className="primary-button h-8 w-8 shrink-0 rounded-lg"
                >
                  {runBusy ? <Loader2 size={15} className="animate-spin" /> : runControl === 'resume'
                    ? <Play size={15} fill="currentColor" /> : <Pause size={15} fill="currentColor" />}
                </button>
              ) : (!isStreaming || inputRequest) && (
                <button
                  type="button"
                  onClick={() => { void handleSend() }}
                  disabled={!hasDraft || !selectedModelAvailable || settingsSaving || (isStreaming && !canSteer) || disabled || uploading || recording || transcribing}
                  className="primary-button h-8 w-8 shrink-0 rounded-lg"
                  aria-label={inputRequest ? 'Reply to continue' : 'Send message'}
                  title={inputRequest ? 'Reply to continue' : 'Send message'}
                >
                  {uploading ? <Loader2 size={15} className="animate-spin" /> : <ArrowUp size={15} />}
                </button>
              )}
            </div>
          </div>
          {modelSelectionError && <div role="alert" className="px-4 pb-2.5 text-[11px] text-st-danger">{modelSelectionError}</div>}
          {runControlError && <div role="alert" className="px-4 pb-2.5 text-[11px] text-st-danger">{runControlError}</div>}
        </div>
      </div>
    </footer>
  )
}

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InputBar } from './InputBar'
import { FALLBACK_MODEL_OPTIONS } from '../features/settings/settingsConfig'
import { uploadAttachment } from '../lib/api/uploads'
import { connectorRequest } from '../lib/api/connectors'
import { searchWorkspaceFiles } from '../lib/api/conversations'

vi.mock('../lib/api/uploads', () => ({ uploadAttachment: vi.fn() }))
vi.mock('../lib/api/connectors', () => ({ connectorRequest: vi.fn() }))
vi.mock('../lib/api/settings', () => ({ fetchSettings: vi.fn(async () => ({ available_skills: [
  { name: 'web-search', display_name: 'Web search', summary: 'Search the web.', enabled: true, hidden: true },
  { name: 'browser-use', display_name: 'Browser use', summary: 'Use Chrome.', enabled: true, hidden: true },
  { name: 'computer-use', display_name: 'Computer use', summary: 'Use Windows apps.', enabled: false, hidden: true },
  { name: 'skill-creator', display_name: 'Skill creator', summary: 'Create skills.', enabled: true, hidden: true },
  { name: 'living-ink', display_name: 'living-ink', summary: 'Design in black ink.', enabled: true, hidden: false },
  { name: 'switched-off', display_name: 'Off', summary: '', enabled: false, hidden: false },
] })) }))
vi.mock('../lib/api/conversations', () => ({ fetchContextUsage: vi.fn(async () => null), searchWorkspaceFiles: vi.fn() }))

beforeEach(() => {
  vi.mocked(connectorRequest).mockImplementation(async (path) => path === '/providers'
    ? { providers: [
      { id: 'github', name: 'GitHub', capabilities: [] },
      { id: 'gmail', name: 'Gmail', capabilities: [] },
      { id: 'slack', name: 'Slack', capabilities: [] },
      { id: 'notion', name: 'Notion', capabilities: [] },
    ] }
    : { accounts: [
      { provider_id: 'github', label: 'My GitHub', enabled: true, state: 'ready', enabled_capabilities: ['read'] },
      { provider_id: 'github', label: 'Work GitHub', enabled: true, state: 'ready', enabled_capabilities: ['read'] },
      { provider_id: 'gmail', label: 'My Gmail', enabled: true, state: 'ready', enabled_capabilities: ['read'] },
      { provider_id: 'slack', label: 'Disabled', enabled: false, state: 'ready', enabled_capabilities: ['read'] },
      { provider_id: 'notion', label: 'Expired', enabled: true, state: 'needs_reauth', enabled_capabilities: ['read'] },
    ] } as any)
})

describe('InputBar model picker', () => {
  afterEach(cleanup)

  it('lists ready connected services individually and sends a connector task after selection', async () => {
    const onSend = vi.fn()
    render(<InputBar onSend={onSend} onStop={vi.fn()} isStreaming={false} conversationId={null}
      modelOptions={FALLBACK_MODEL_OPTIONS} contextRefreshKey={0} approvalMode="default"
      onApprovalModeChange={vi.fn()} onModelSelectionChange={vi.fn()}
      modelSelection={{ provider: 'openai', model_name: 'gpt-6-luna', reasoning_effort: 'medium' }} />)
    const input = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(input, { target: { value: '/' } })
    await screen.findByRole('option', { name: /GitHub \/github/ })
    // /compact, two apps and three enabled skills
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(6))
    expect(screen.queryByRole('option', { name: /\/connector|Slack|Notion/ })).not.toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
    expect(input).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Remove GitHub connector' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled()
    fireEvent.change(input, { target: { value: 'list my open pull requests' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Use the GitHub connector to list my open pull requests', []))
    expect(screen.queryByRole('button', { name: 'Remove GitHub connector' })).not.toBeInTheDocument()
  })

  it('sends a message entered before the models have loaded, once, unless it was edited', async () => {
    const onSend = vi.fn()
    const bar = (loading: boolean) => <InputBar onSend={onSend} onStop={vi.fn()} isStreaming={false} conversationId={null}
      modelOptions={FALLBACK_MODEL_OPTIONS} modelCatalogLoading={loading} contextRefreshKey={0} approvalMode="default"
      onApprovalModeChange={vi.fn()} onModelSelectionChange={vi.fn()}
      modelSelection={{ provider: 'openai', model_name: 'gpt-6-luna', reasoning_effort: 'medium' }} />
    const { rerender } = render(bar(true))
    const input = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(input, { target: { value: 'Clean the sales file' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
    expect(screen.getByText('Sending when your models have loaded…')).toBeInTheDocument()
    rerender(bar(false))
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Clean the sales file', []))
    await waitFor(() => expect(input).toHaveValue(''))

    // Editing the text takes the request back.
    rerender(bar(true))
    fireEvent.change(input, { target: { value: 'Second' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.change(input, { target: { value: 'Second thoughts' } })
    expect(screen.queryByText('Sending when your models have loaded…')).not.toBeInTheDocument()
    rerender(bar(false))
    expect(input).toHaveValue('Second thoughts')
    expect(onSend).toHaveBeenCalledTimes(1)
  })

  it('filters connected apps and inserts the selected command on click without sending', async () => {
    const onSend = vi.fn()
    render(<InputBar onSend={onSend} onStop={vi.fn()} isStreaming={false} conversationId={null}
      modelOptions={FALLBACK_MODEL_OPTIONS} contextRefreshKey={0} approvalMode="default"
      onApprovalModeChange={vi.fn()} onModelSelectionChange={vi.fn()}
      modelSelection={{ provider: 'openai', model_name: 'gpt-6-luna', reasoning_effort: 'medium' }} />)
    const input = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(input, { target: { value: '/gm' } })
    fireEvent.click(await screen.findByRole('option', { name: /Gmail \/gmail/ }))
    expect(input).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Remove Gmail connector' })).toBeInTheDocument()
    expect(onSend).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('removes a connector chip without changing the task text', async () => {
    const onSend = vi.fn()
    render(<InputBar onSend={onSend} onStop={vi.fn()} isStreaming={false} conversationId={null}
      modelOptions={FALLBACK_MODEL_OPTIONS} contextRefreshKey={0} approvalMode="default"
      onApprovalModeChange={vi.fn()} onModelSelectionChange={vi.fn()}
      modelSelection={{ provider: 'openai', model_name: 'gpt-6-luna', reasoning_effort: 'medium' }} />)
    const input = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(input, { target: { value: '/gm' } })
    fireEvent.click(await screen.findByRole('option', { name: /Gmail \/gmail/ }))
    fireEvent.change(input, { target: { value: 'summarize recent messages' } })
    fireEvent.click(screen.getByRole('button', { name: 'Remove Gmail connector' }))
    expect(input).toHaveValue('summarize recent messages')
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('summarize recent messages', []))
  })

  it('supports multiple connector chips and Backspace on an empty task', async () => {
    render(<InputBar onSend={vi.fn()} onStop={vi.fn()} isStreaming={false} conversationId={null}
      modelOptions={FALLBACK_MODEL_OPTIONS} contextRefreshKey={0} approvalMode="default"
      onApprovalModeChange={vi.fn()} onModelSelectionChange={vi.fn()}
      modelSelection={{ provider: 'openai', model_name: 'gpt-6-luna', reasoning_effort: 'medium' }} />)
    const input = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(input, { target: { value: '/git' } })
    fireEvent.click(await screen.findByRole('option', { name: /GitHub \/github/ }))
    fireEvent.change(input, { target: { value: '/gm' } })
    fireEvent.click(await screen.findByRole('option', { name: /Gmail \/gmail/ }))
    expect(screen.getByRole('button', { name: 'Remove GitHub connector' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove Gmail connector' })).toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'Backspace' })
    expect(screen.queryByRole('button', { name: 'Remove Gmail connector' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove GitHub connector' })).toBeInTheDocument()
  })

  it('turns a typed connector command into a chip when followed by a space', async () => {
    const onSend = vi.fn()
    render(<InputBar onSend={onSend} onStop={vi.fn()} isStreaming={false} conversationId={null}
      modelOptions={FALLBACK_MODEL_OPTIONS} contextRefreshKey={0} approvalMode="default"
      onApprovalModeChange={vi.fn()} onModelSelectionChange={vi.fn()}
      modelSelection={{ provider: 'openai', model_name: 'gpt-6-luna', reasoning_effort: 'medium' }} />)
    const input = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(input, { target: { value: '/github' } })
    await screen.findByRole('option', { name: /GitHub \/github/ })
    fireEvent.change(input, { target: { value: '/github list issues' } })
    expect(input).toHaveValue('list issues')
    expect(screen.getByRole('button', { name: 'Remove GitHub connector' })).toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Use the GitHub connector to list issues', []))
  })

  it('allows retrying connector loading without exposing stale connections', async () => {
    vi.mocked(connectorRequest).mockRejectedValue(new Error('offline'))
    render(<InputBar onSend={vi.fn()} onStop={vi.fn()} isStreaming={false} conversationId={null}
      modelOptions={FALLBACK_MODEL_OPTIONS} contextRefreshKey={0} approvalMode="default"
      onApprovalModeChange={vi.fn()} onModelSelectionChange={vi.fn()}
      modelSelection={{ provider: 'openai', model_name: 'gpt-6-luna', reasoning_effort: 'medium' }} />)
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: '/' } })
    expect(await screen.findByText(/Could not load connected apps/)).toBeInTheDocument()
    vi.mocked(connectorRequest).mockImplementation(async (path) => path === '/providers' ? { providers: [] } : { accounts: [] } as any)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText(/No connected apps ready/)).toBeInTheDocument()
  })

  it('refreshes connected services when the slash menu opens again', async () => {
    render(<InputBar onSend={vi.fn()} onStop={vi.fn()} isStreaming={false} conversationId={null}
      modelOptions={FALLBACK_MODEL_OPTIONS} contextRefreshKey={0} approvalMode="default"
      onApprovalModeChange={vi.fn()} onModelSelectionChange={vi.fn()}
      modelSelection={{ provider: 'openai', model_name: 'gpt-6-luna', reasoning_effort: 'medium' }} />)
    const input = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(input, { target: { value: '/' } })
    await screen.findByRole('option', { name: /GitHub \/github/ })
    fireEvent.keyDown(input, { key: 'Escape' })
    vi.mocked(connectorRequest).mockImplementation(async (path) => path === '/providers' ? { providers: [] } : { accounts: [] } as any)
    fireEvent.change(input, { target: { value: '/git' } })
    expect(await screen.findByText(/No connected apps ready/)).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /GitHub/ })).not.toBeInTheDocument()
  })

  const composer = (props: Partial<React.ComponentProps<typeof InputBar>> = {}) => {
    const onSend = vi.fn()
    render(<InputBar onSend={onSend} onStop={vi.fn()} isStreaming={false} conversationId={null} workspaceDir="C:/project"
      modelOptions={FALLBACK_MODEL_OPTIONS} contextRefreshKey={0} approvalMode="default"
      onApprovalModeChange={vi.fn()} onModelSelectionChange={vi.fn()}
      modelSelection={{ provider: 'openai', model_name: 'gpt-6-luna', reasoning_effort: 'medium' }} {...props} />)
    return { onSend, input: screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }) }
  }

  it('lists the user\'s skills and three built-in ones after / and asks for the chosen one', async () => {
    const { onSend, input } = composer()
    fireEvent.change(input, { target: { value: '/' } })
    await screen.findByRole('option', { name: /living-ink \/living-ink/ })
    const names = screen.getAllByRole('option').map((option) => option.textContent)
    expect(names.findIndex((name) => name?.includes('/living-ink'))).toBeLessThan(names.findIndex((name) => name?.includes('/browser-use')))
    expect(names.join()).toContain('/skill-creator')
    expect(names.join()).not.toMatch(/switched-off|computer-use|web-search/) // the first two are turned off
    fireEvent.change(input, { target: { value: '/liv' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Remove living-ink skill' })).toBeInTheDocument()
    fireEvent.change(input, { target: { value: 'restyle the page' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Use the living-ink skill to restyle the page', []))
  })

  it('offers skills when / is typed inside a message, and keeps the rest of it', async () => {
    const { onSend, input } = composer()
    fireEvent.change(input, { target: { value: 'restyle the page /liv' } })
    await screen.findByRole('option', { name: /living-ink \/living-ink/ })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('listbox', { name: 'Chat commands' })).not.toBeInTheDocument()
    fireEvent.change(input, { target: { value: 'restyle /  the page' } })
    input.setSelectionRange(9, 9)
    fireEvent.select(input)
    await screen.findByRole('option', { name: /living-ink \/living-ink/ })
    // /compact replaces a whole message, so it is not offered inside one
    expect(screen.queryByRole('option', { name: /\/compact/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: /living-ink \/living-ink/ }))
    expect(input).toHaveValue('restyle  the page')
    expect(onSend).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: 'restyle the page in /usr' } })
    expect(screen.queryByRole('listbox', { name: 'Chat commands' })).not.toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Use the living-ink skill to restyle the page in /usr', []))
  })

  it('lists project files after @ and puts the chosen path in the message', async () => {
    vi.mocked(searchWorkspaceFiles).mockResolvedValue({ files: [{ path: 'docs', folder: true }, { path: 'docs/my notes.md', folder: false }], complete: true })
    const { onSend, input } = composer()
    fireEvent.change(input, { target: { value: 'read @do' } })
    expect(screen.getByText('Loading files…')).toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'Enter' }) // too early to choose, and not a message yet
    await screen.findByRole('option', { name: /my notes\.md/ })
    expect(searchWorkspaceFiles).toHaveBeenLastCalledWith('C:/project', 'do', expect.anything())
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(input).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { selected: true }).id)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input).toHaveValue('read @"docs/my notes.md" ')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(onSend).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('read @"docs/my notes.md"', []))
  })

  it('closes the file list on Escape, and sends when nothing matches', async () => {
    vi.mocked(searchWorkspaceFiles).mockResolvedValue({ files: [], complete: true })
    const { onSend, input } = composer()
    fireEvent.change(input, { target: { value: 'ask @' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('listbox', { name: 'Project files' })).not.toBeInTheDocument()
    fireEvent.change(input, { target: { value: 'ask ' } })
    fireEvent.change(input, { target: { value: 'ask @alex' } })
    expect(await screen.findByText('No matching files in this folder.')).toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('ask @alex', []))
  })

  it('dismisses slash command suggestions on Escape without clearing typed text', () => {
    render(<InputBar onSend={vi.fn()} onStop={vi.fn()} isStreaming={false} conversationId={null}
      modelOptions={FALLBACK_MODEL_OPTIONS} contextRefreshKey={0} approvalMode="default"
      onApprovalModeChange={vi.fn()} onModelSelectionChange={vi.fn()}
      modelSelection={{ provider: 'openai', model_name: 'gpt-6-luna', reasoning_effort: 'medium' }} />)
    const input = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(input, { target: { value: '/comp' } })
    expect(screen.getAllByRole('option').length).toBeGreaterThan(0)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
    expect(input).toHaveValue('/comp')
  })

  it('allows choosing a folder only before a chat is created', () => {
    const common = { onSend: vi.fn(), onStop: vi.fn(), isStreaming: false, modelOptions: FALLBACK_MODEL_OPTIONS,
      contextRefreshKey: 0, approvalMode: 'default' as const, onApprovalModeChange: vi.fn(),
      onModelSelectionChange: vi.fn(), onWorkspaceChange: vi.fn(), workspaceDir: 'C:/Projects/demo',
      modelSelection: { provider: 'openai' as const, model_name: 'gpt-6-luna', reasoning_effort: 'medium' as const } }
    const { rerender } = render(<InputBar {...common} conversationId={null} />)
    expect(screen.getByRole('button', { name: 'Choose working folder' })).toBeEnabled()
    rerender(<InputBar {...common} conversationId="saved-chat" />)
    expect(screen.queryByRole('button', { name: 'Choose working folder' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Use default workspace' })).not.toBeInTheDocument()
    expect(screen.queryByText('demo')).not.toBeInTheDocument()
    rerender(<InputBar {...common} conversationId={null} isStreaming />)
    expect(screen.queryByRole('button', { name: 'Choose working folder' })).not.toBeInTheDocument()
    rerender(<InputBar {...common} conversationId={null} />)
    expect(screen.getByRole('button', { name: 'Choose working folder' })).toBeEnabled()
  })

  it('uses one primary button for Send, Pause and Continue, keeping Stop and Enter steering', async () => {
    const control = vi.fn().mockResolvedValue(undefined)
    const onSteer = vi.fn().mockResolvedValue(undefined)
    const common = {
      onSend: vi.fn(), onStop: vi.fn(), conversationId: null, contextRefreshKey: 0,
      approvalMode: 'default' as const, onApprovalModeChange: vi.fn(),
      modelOptions: FALLBACK_MODEL_OPTIONS, onModelSelectionChange: vi.fn(),
      modelSelection: { provider: 'openai' as const, model_name: 'gpt-6-luna', reasoning_effort: 'medium' as const },
      onRunControl: control, onSteer, steeringConversationId: 'running-chat', onQueue: vi.fn(),
    }
    const { rerender } = render(<InputBar {...common} isStreaming runControl="pause" />)
    const composer = screen.getByRole('textbox', { name: 'Message' })
    expect(screen.getByRole('button', { name: 'Stop response' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Queue message' })).not.toBeInTheDocument()
    fireEvent.change(composer, { target: { value: 'Check the other folder' } })
    expect(screen.getByRole('button', { name: 'Queue message' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: /Steer message|Send message/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pause execution' })).toHaveClass('primary-button')
    fireEvent.keyDown(composer, { key: 'Enter' })
    await waitFor(() => expect(composer).toHaveValue(''))
    expect(onSteer).toHaveBeenCalledWith('Check the other folder', [])
    expect(control).not.toHaveBeenCalled()
    fireEvent.change(composer, { target: { value: 'Keep my draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Pause execution' }))
    await waitFor(() => expect(control).toHaveBeenCalledTimes(1))
    rerender(<InputBar {...common} isStreaming runControl="pausing" />)
    expect(screen.getByRole('button', { name: 'Pausing safely' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Stop response' })).toBeInTheDocument()
    rerender(<InputBar {...common} isStreaming={false} runControl="resume" />)
    expect(screen.getByRole('button', { name: 'Send message' })).not.toHaveClass('primary-button')
    expect(screen.getByRole('button', { name: 'Continue execution' })).toHaveClass('primary-button')
    fireEvent.click(screen.getByRole('button', { name: 'Continue execution' }))
    await waitFor(() => expect(control).toHaveBeenCalledTimes(2))
    rerender(<InputBar {...common} isStreaming={false} />)
    expect(composer).toHaveValue('Keep my draft')
    expect(common.onSend).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Send message' })).toBeInTheDocument()
  })

  it('uses the same catalog labels and prevents sending through an unconfigured connection', () => {
    const onSend = vi.fn()
    const catalog = { providers: [{
      id: 'gemini' as const, label: 'Google', models: ['remote:model'],
      labels: { 'remote:model': 'My model' }, available: false,
      unavailable_reason: 'Add credentials in Settings.', reasoning_efforts: { 'remote:model': [] },
    }] }
    const common = {
      onSend, onStop: vi.fn(), isStreaming: false, conversationId: null, contextRefreshKey: 0,
      approvalMode: 'default' as const, onApprovalModeChange: vi.fn(), onModelSelectionChange: vi.fn(),
      modelSelection: { provider: 'gemini' as const, model_name: 'remote:model', reasoning_effort: 'medium' as const },
    }
    const { rerender } = render(<InputBar {...common} modelOptions={catalog} />)
    expect(screen.getByRole('button', { name: 'Model' })).toHaveTextContent('My model · Google')
    fireEvent.click(screen.getByRole('button', { name: 'Model' }))
    expect(screen.getByRole('option', { name: 'My model · Google · unavailable' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Reasoning effort' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Hello' } })
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('Add credentials in Settings.')
    rerender(<InputBar {...common} modelOptions={{ providers: [{ ...catalog.providers[0], available: true }] }} />)
    expect(screen.getByRole('option', { name: 'My model · Google' })).not.toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    expect(onSend).toHaveBeenCalledTimes(1)
  })

  it.each(['modelSelectionDisabled', 'approvalModeDisabled'] as const)('waits for %s settings to save before sending', (savingProp) => {
    const onSend = vi.fn()
    const props = {
      onSend, onStop: vi.fn(), isStreaming: false, conversationId: null,
      contextRefreshKey: 0, approvalMode: 'default' as const, onApprovalModeChange: vi.fn(),
      modelOptions: FALLBACK_MODEL_OPTIONS, onModelSelectionChange: vi.fn(),
      modelSelection: { provider: 'openai' as const, model_name: 'gpt-6-luna', reasoning_effort: 'medium' as const },
    }
    const { rerender } = render(<InputBar {...props} {...{ [savingProp]: true }} />)
    const composer = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(composer, { target: { value: 'Hello' } })
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled()
    fireEvent.keyDown(composer, { key: 'Enter' })
    fireEvent.change(composer, { target: { value: '/comp' } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
    rerender(<InputBar {...props} {...{ [savingProp]: false }} />)
    fireEvent.change(composer, { target: { value: 'Hello' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    expect(onSend).toHaveBeenCalledWith('Hello', [])
  })

  it('keeps saved models usable while the catalog is unavailable', () => {
    render(<InputBar onSend={vi.fn()} onStop={vi.fn()} isStreaming={false} conversationId={null} contextRefreshKey={0}
      approvalMode="default" onApprovalModeChange={vi.fn()} modelOptions={FALLBACK_MODEL_OPTIONS}
      onModelSelectionChange={vi.fn()} modelSelection={{ provider: 'openai', model_name: 'saved:model', reasoning_effort: 'medium' }} />)
    expect(screen.getByRole('button', { name: 'Model' })).toHaveTextContent('Saved model')
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Hello' } })
    expect(screen.getByRole('button', { name: 'Send message' })).not.toBeDisabled()
  })
})

describe('InputBar clipboard attachments', () => {
  const createObjectURL = vi.fn(() => 'blob:composer-preview')
  const revokeObjectURL = vi.fn()
  const BrowserURL = URL
  beforeEach(() => {
    vi.stubGlobal('URL', class extends BrowserURL {
      static createObjectURL = createObjectURL
      static revokeObjectURL = revokeObjectURL
    })
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  const props = {
    onSend: vi.fn(),
    onStop: vi.fn(),
    isStreaming: false,
    conversationId: null,
    contextRefreshKey: 0,
    approvalMode: 'default' as const,
    onApprovalModeChange: vi.fn(),
    modelOptions: FALLBACK_MODEL_OPTIONS,
    onModelSelectionChange: vi.fn(),
    modelSelection: {
      provider: 'openai' as const,
      model_name: 'gpt-6-luna',
      reasoning_effort: 'medium' as const,
    },
  }

  it('isolates question drafts and attachments and keeps them when a new chat receives its id', () => {
    const request = { request_id: 'q1', question: 'Which report?', kind: 'answer' as const }
    const { rerender } = render(<InputBar {...props} isStreaming />)
    const composer = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(composer, { target: { value: 'Private draft A' } })
    rerender(<InputBar {...props} isStreaming onSteer={vi.fn()} steeringConversationId="a" inputRequest={request} />)
    fireEvent.paste(composer, { clipboardData: { files: [new File(['a'], 'a.txt')], items: [] } })
    expect(composer).toHaveValue('Private draft A')
    rerender(<InputBar {...props} conversationId="a" />)
    expect(composer).toHaveValue('Private draft A')
    rerender(<InputBar {...props} conversationId="b" />)
    expect(composer).toHaveValue('')
    expect(screen.queryByText('a.txt')).toBeNull()
    fireEvent.change(composer, { target: { value: 'B' } })
    rerender(<InputBar {...props} conversationId="a" isStreaming steeringConversationId="a" inputRequest={request} />)
    expect(composer).toHaveValue('Private draft A')
    expect(screen.getByText('a.txt')).toBeVisible()
  })

  it.each([true, false])('keeps a different chat intact after a delayed reply settles (success %s)', async (success) => {
    let finish!: () => void
    const onSteer = () => new Promise<void>((resolve, reject) => {
      finish = () => success ? resolve() : reject(new Error('Reply expired'))
    })
    const request = { request_id: 'q1', question: 'Which report?', kind: 'answer' as const }
    const { rerender } = render(<InputBar {...props} conversationId="a" isStreaming onSteer={onSteer}
      steeringConversationId="a" inputRequest={request} />)
    const composer = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(composer, { target: { value: 'A' } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    rerender(<InputBar {...props} conversationId="b" />)
    expect(composer).toBeEnabled()
    fireEvent.change(composer, { target: { value: 'Draft B' } })
    await act(async () => finish())
    expect(composer).toHaveValue('Draft B')
    expect(screen.queryByText('Reply expired')).toBeNull()
    rerender(<InputBar {...props} conversationId="a" />)
    expect(composer).toHaveValue(success ? '' : 'A')
  })

  it('replies to the current question with Enter and retains the draft after a rejected delivery', async () => {
    const onSteer = vi.fn().mockRejectedValueOnce(new Error('Question expired')).mockResolvedValueOnce(undefined)
    const onQueue = vi.fn()
    render(<InputBar {...props} isStreaming onSteer={onSteer} steeringConversationId="chat" onQueue={onQueue}
      inputRequest={{ request_id: 'q1', question: 'Which month?', kind: 'answer' }} />)
    const composer = screen.getByRole('textbox', { name: 'Message' })
    expect(composer).toHaveAttribute('placeholder', 'Reply to continue…')
    expect(screen.getByRole('status', { name: 'Needs your input' })).toHaveTextContent('Which month?')
    expect(composer).toHaveAccessibleDescription('Which month?')
    expect(screen.queryByRole('button', { name: 'Queue message' })).toBeNull()
    fireEvent.change(composer, { target: { value: 'June' } })
    fireEvent.keyDown(composer, { key: 'Tab' })
    expect(onQueue).not.toHaveBeenCalled()
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(await screen.findByRole('alert')).toHaveTextContent('Question expired')
    expect(composer).toHaveValue('June')
    expect(onSteer).toHaveBeenCalledWith('June', [], 'q1')
    fireEvent.click(screen.getByRole('button', { name: 'Reply to continue' }))
    await waitFor(() => expect(composer).toHaveValue(''))
    expect(props.onSend).not.toHaveBeenCalled()
  })

  it('requires an explicit Chrome acknowledgement and never submits or erases the composer draft', async () => {
    const onSteer = vi.fn().mockResolvedValue(undefined)
    const { rerender } = render(<InputBar {...props} />)
    const composer = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(composer, { target: { value: 'Existing draft' } })
    rerender(<InputBar {...props} isStreaming onSteer={onSteer} steeringConversationId="chat"
      inputRequest={{ request_id: 'q2', question: 'Sign in in Chrome.', kind: 'handoff' }} />)
    expect(composer).toBeDisabled()
    const step = screen.getByRole('status', { name: 'Needs your input' })
    expect(step).toHaveTextContent('Sign in in Chrome.')
    expect(step).toHaveTextContent('Keep passwords and verification codes out of chat.')
    expect(screen.getByRole('button', { name: 'Attach files' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Stop response' })).toBeEnabled()
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onSteer).not.toHaveBeenCalled()
    const done = screen.getByRole('button', { name: 'Done in Chrome' })
    fireEvent.click(done)
    await waitFor(() => expect(done).toBeEnabled())
    expect(onSteer).toHaveBeenCalledExactlyOnceWith('Done in Chrome', [], 'q2')
    expect(composer).toHaveValue('Existing draft')
    expect(props.onSend).not.toHaveBeenCalled()
  })

  it('sends steering messages beside Stop and preserves the draft on delivery failure', async () => {
    const onSteer = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Turn finished'))
    render(<InputBar {...props} isStreaming onSteer={onSteer} steeringConversationId="running-chat" />)
    const composer = screen.getByRole('textbox', { name: 'Message' })
    const image = new File(['image'], 'steering.png', { type: 'image/png' })
    const attachment = { id: 'steer-image', name: image.name, path: 'attachment://steer-image', mime_type: image.type, size: image.size, conversation_id: 'running-chat' }
    vi.mocked(uploadAttachment).mockResolvedValueOnce(attachment)
    fireEvent.paste(composer, { clipboardData: { files: [image], items: [] } })
    fireEvent.change(composer, { target: { value: 'Use a table' } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    await waitFor(() => expect(composer).toHaveValue(''))
    expect(onSteer).toHaveBeenCalledWith('Use a table', [attachment])
    expect(uploadAttachment).toHaveBeenCalledWith(image, 'running-chat')
    expect(props.onSend).not.toHaveBeenCalled()
    expect(props.onStop).not.toHaveBeenCalled()
    fireEvent.change(composer, { target: { value: 'Keep it short' } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(await screen.findByText('Turn finished')).toBeInTheDocument()
    expect(composer).toHaveValue('Keep it short')
    fireEvent.click(screen.getByRole('button', { name: 'Stop response' }))
    expect(props.onStop).toHaveBeenCalledTimes(1)
  })

  it('queues with Tab while a reply runs, and edits or removes queued messages', async () => {
    const onQueue = vi.fn()
    const onSteer = vi.fn()
    const onRemoveQueued = vi.fn()
    const onSendQueuedNow = vi.fn()
    const queued = [
      { id: 'q1', text: 'Then write tests', attachments: [], conversationId: 'running-chat' },
      { id: 'q2', text: 'And update the README', attachments: [], conversationId: 'running-chat' },
    ]
    const { rerender } = render(<InputBar {...props} isStreaming onSteer={onSteer} steeringConversationId="running-chat"
      onQueue={onQueue} queued={queued} onRemoveQueued={onRemoveQueued} onSendQueuedNow={onSendQueuedNow} />)
    const composer = screen.getByRole('textbox', { name: 'Message' })
    expect(composer).toHaveAttribute('placeholder', expect.stringContaining('Tab to queue'))
    fireEvent.change(composer, { target: { value: 'Also check the logs' } })
    fireEvent.keyDown(composer, { key: 'Tab' })
    await waitFor(() => expect(composer).toHaveValue(''))
    expect(onQueue).toHaveBeenCalledWith('Also check the logs', [])
    expect(onSteer).not.toHaveBeenCalled()

    const list = screen.getByRole('group', { name: 'Queued messages' })
    expect(list).toHaveTextContent('sends when this reply ends')
    expect(screen.queryByRole('button', { name: 'Send now' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit queued message 1' }))
    expect(onRemoveQueued).toHaveBeenCalledWith('q1')
    expect(composer).toHaveValue('Then write tests')
    fireEvent.click(screen.getByRole('button', { name: 'Remove queued message 2' }))
    expect(onRemoveQueued).toHaveBeenCalledWith('q2')

    // After Stop the queue waits; the first item can be sent by hand.
    rerender(<InputBar {...props} onQueue={onQueue} queued={queued} queuePaused onRemoveQueued={onRemoveQueued} onSendQueuedNow={onSendQueuedNow} />)
    expect(screen.getByRole('group', { name: 'Queued messages' })).toHaveTextContent('held after Stop')
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }))
    expect(onSendQueuedNow).toHaveBeenCalledWith('q1')
    expect(screen.queryByRole('button', { name: 'Queue message' })).not.toBeInTheDocument()
  })

  it.each(['files', 'items'] as const)('pastes images and documents from clipboard %s and sends them once', async (source) => {
    const image = new File(['image'], 'screenshot.png', { type: 'image/png' })
    const document = new File(['document'], 'report.pdf', { type: 'application/pdf' })
    const files = [image, document]
    const attachments = files.map((file, index) => ({
      id: `upload-${index}`, name: file.name, mime_type: file.type, size: file.size,
      path: `/uploads/${file.name}`, conversation_id: 'pending',
    }))
    vi.mocked(uploadAttachment).mockResolvedValueOnce(attachments[0]).mockResolvedValueOnce(attachments[1])
    render(<InputBar {...props} />)
    const composer = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(composer, { target: { value: 'Please review these' } })
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: {
      files: source === 'files' ? files : [],
      items: files.map((file) => ({ kind: 'file', getAsFile: () => file })),
    } })
    fireEvent(composer, paste)
    expect(paste.defaultPrevented).toBe(true)
    expect(composer).toHaveValue('Please review these')
    expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(2)
    const preview = screen.getByRole('img', { name: 'Preview of screenshot.png' })
    expect(preview).toHaveAttribute('src', 'blob:composer-preview')
    expect(createObjectURL).toHaveBeenCalledWith(image)
    expect(screen.queryByText('screenshot.png')).not.toBeInTheDocument()
    expect(screen.getByText('report.pdf')).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Attachments' }).compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(uploadAttachment).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(props.onSend).toHaveBeenCalledWith('Please review these', attachments))
    expect(uploadAttachment).toHaveBeenCalledTimes(2)
    expect(uploadAttachment).toHaveBeenNthCalledWith(1, image, null)
    expect(uploadAttachment).toHaveBeenNthCalledWith(2, document, null)
    expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeInTheDocument()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:composer-preview')
  })

  it('leaves normal text paste to the textarea', () => {
    render(<InputBar {...props} />)
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: {
      files: [], items: [{ kind: 'string' }],
    } })
    fireEvent(screen.getByRole('textbox', { name: 'Message' }), paste)
    expect(paste.defaultPrevented).toBe(false)
    expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeInTheDocument()
  })

  it('previews picked images and releases previews when removed or the composer closes', () => {
    const { container, unmount } = render(<InputBar {...props} />)
    const picker = container.querySelector('input[type="file"]')!
    const image = new File(['image'], 'photo.png')
    fireEvent.change(picker, { target: { files: [image] } })
    expect(screen.getByRole('img', { name: 'Preview of photo.png' })).toHaveAttribute('src', 'blob:composer-preview')
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo.png' }))
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(revokeObjectURL).toHaveBeenCalledTimes(1)
    fireEvent.change(picker, { target: { files: [image] } })
    unmount()
    expect(revokeObjectURL).toHaveBeenCalledTimes(2)
    expect(uploadAttachment).not.toHaveBeenCalled()
  })

  it('preserves a Chinese draft, selected connector, and file when adding a suggestion', async () => {
    const onSend = vi.fn()
    const { rerender } = render(<InputBar {...props} onSend={onSend} />)
    const composer = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })
    fireEvent.change(composer, { target: { value: '/git' } })
    fireEvent.click(await screen.findByRole('option', { name: /GitHub \/github/ }))
    fireEvent.change(composer, { target: { value: '结合项目资料\n请用中文回答' } })
    composer.setSelectionRange(0, 6)
    fireEvent.paste(composer, { clipboardData: { files: [new File(['a'], 'notes.txt', { type: 'text/plain' })], items: [] } })
    rerender(<InputBar {...props} onSend={onSend} draftFill={{ text: 'Summarize this workspace.', key: 1 }} />)
    expect(composer).toHaveValue('结合项目资料\nSummarize this workspace.\n请用中文回答')
    await waitFor(() => expect(composer.selectionStart).toBe('结合项目资料\nSummarize this workspace.'.length))
    expect(screen.getByRole('button', { name: 'Remove GitHub connector' })).toBeInTheDocument()
    expect(screen.getByText('notes.txt')).toBeInTheDocument()
    expect(onSend).not.toHaveBeenCalled()
  })

  it('ignores IME confirmation Enter with keyCode 229 and fills draftFill without sending', async () => {
    const onSend = vi.fn()
    const { rerender } = render(<InputBar {...props} onSend={onSend} />)
    const composer = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(composer, { target: { value: 'ni hao' } })
    fireEvent.keyDown(composer, { key: 'Enter', keyCode: 229 })
    expect(onSend).not.toHaveBeenCalled()

    rerender(<InputBar {...props} onSend={onSend} draftFill={{ text: 'Summarize the key files.', key: 1 }} />)
    expect(composer).toHaveValue('ni hao\nSummarize the key files.')
    rerender(<InputBar {...props} onSend={onSend} draftFill={{ text: 'Summarize the key files.', key: 1 }} />)
    expect(composer).toHaveValue('ni hao\nSummarize the key files.')
    await waitFor(() => expect(composer).toHaveFocus())
    expect(onSend).not.toHaveBeenCalled()
  })
})

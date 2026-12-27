import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ModelPicker } from './ModelPicker'
import type { ModelOptions } from '../lib/api/types'
import { normalizeDraft } from '../features/settings/settingsConfig'
import type { AgentSettings } from '../lib/api/types'

afterEach(cleanup)

it('keeps an unavailable selection unchanged and uses catalog reasoning capabilities when switching', () => {
  const onChange = vi.fn()
  const catalog: ModelOptions = { providers: [{
    id: 'codex', label: 'Account', available: true, models: ['model:one', 'model:two'],
    labels: { 'model:one': 'First model', 'model:two': 'Second model' },
    reasoning_efforts: { 'model:one': ['low', 'high'], 'model:two': [] },
  }] }
  const initial = { provider: 'codex' as const, model_name: 'removed:model', reasoning_effort: 'medium' as const }
  const { rerender } = render(<ModelPicker value={initial} catalog={catalog} onChange={onChange} />)
  expect(screen.getByRole('button', { name: 'Model' })).toHaveTextContent('removed:model · Account')
  fireEvent.click(screen.getByRole('button', { name: 'Model' }))
  expect(screen.getByRole('option', { name: 'removed:model · Account · not listed' })).toBeInTheDocument()
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('option', { name: 'First model · Account' }))
  expect(onChange).toHaveBeenCalledWith({ provider: 'codex', model_name: 'model:one', reasoning_effort: 'low' })
  rerender(<ModelPicker value={{ ...initial, model_name: 'model:one', reasoning_effort: 'low' }} catalog={catalog} onChange={onChange} />)
  fireEvent.click(screen.getByRole('button', { name: 'Reasoning effort' }))
  // The same word Codex uses for "low".
  expect(screen.getByRole('option', { name: 'Light' })).toBeVisible()
  fireEvent.click(screen.getByRole('option', { name: 'High' }))
  expect(onChange).toHaveBeenLastCalledWith({ provider: 'codex', model_name: 'model:one', reasoning_effort: 'high' })
  rerender(<ModelPicker value={{ ...initial, model_name: 'model:two' }} catalog={catalog} onChange={onChange} />)
  expect(screen.queryByRole('button', { name: 'Reasoning effort' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Model' })).toHaveTextContent('Second model · Account')
})

const capability = {
  tools: true, vision: false, context_tokens: 32_768, context_known: true, checked: true,
  chosen_mode: 'full', tool_mode: 'full', full_context_tokens: 25_000, essential_context_tokens: 5_300,
} as const

it('separates local services from each other and from cloud models, and names their limits', () => {
  const onChange = vi.fn()
  const catalog: ModelOptions = { providers: [
    { id: 'openai', label: 'OpenAI API', available: true, models: Array.from({ length: 9 }, (_, index) => `gpt-${index}`) },
    { id: 'local:a1', label: 'Ollama', available: true, on_this_computer: true, models: ['agent', 'chat', 'files', 'new', 'planned'], capabilities: {
      agent: capability,
      chat: { ...capability, tool_mode: 'chat' },
      files: { ...capability, chosen_mode: 'essential', tool_mode: 'essential' },
      // Nothing has been asked yet, so only the user's own choice is certain.
      new: { ...capability, checked: false, tool_mode: 'chat' },
      planned: { ...capability, checked: false, chosen_mode: 'essential', tool_mode: 'chat' },
    } },
    { id: 'local:b2', label: 'Workshop PC', available: true, on_this_computer: false, host: '192.168.1.5', models: ['agent'] },
  ] }
  render(<ModelPicker value={{ provider: 'local:a1', model_name: 'agent', reasoning_effort: 'medium' }} catalog={catalog} onChange={onChange} />)
  expect(screen.getByRole('button', { name: 'Model' })).toHaveTextContent('agent · Ollama')
  expect(screen.queryByRole('button', { name: 'Reasoning effort' })).not.toBeInTheDocument()
  const scrolled = vi.fn()
  Element.prototype.scrollIntoView = function scrollIntoView() { scrolled(this.textContent) }
  fireEvent.click(screen.getByRole('button', { name: 'Model' }))
  // The current model is in view even below a long list of cloud models.
  expect(scrolled).toHaveBeenCalledWith('agent · Ollama')
  for (const group of ['OpenAI API · cloud', 'Ollama · on this computer', 'Workshop PC · on 192.168.1.5']) {
    expect(screen.getByText(group)).toBeInTheDocument()
  }
  for (const name of ['chat · Ollama · chat only', 'files · Ollama · essential tools', 'new · Ollama', 'planned · Ollama · essential tools']) {
    expect(screen.getByRole('option', { name })).toBeInTheDocument()
  }
  fireEvent.click(screen.getByRole('option', { name: 'agent · Workshop PC' }))
  expect(onChange).toHaveBeenCalledWith({ provider: 'local:b2', model_name: 'agent', reasoning_effort: 'medium' })
})

it('keeps a choice whose local service was removed, and says so', () => {
  const onChange = vi.fn()
  const catalog: ModelOptions = { providers: [{ id: 'openai', label: 'OpenAI API', available: true, models: ['gpt'] }] }
  render(<ModelPicker value={{ provider: 'local:gone', model_name: 'm', reasoning_effort: 'medium' }} catalog={catalog} onChange={onChange} onRetry={vi.fn()} />)
  expect(screen.getByRole('button', { name: 'Model' })).toHaveTextContent('m · removed service')
  expect(screen.getByRole('status')).toHaveTextContent('This local service was removed. Choose another model.')
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  expect(onChange).not.toHaveBeenCalled()
})

it('filters a dynamic catalog while keeping the selected model and default action reachable', () => {
  const onDefault = vi.fn()
  const catalog: ModelOptions = { providers: [{ id: 'openai', label: 'Cloud', models: Array.from({ length: 12 }, (_, i) => `model-${i}`) }] }
  render(<ModelPicker value={{ provider: 'openai', model_name: 'model-0', reasoning_effort: 'medium' }} catalog={catalog}
    onChange={vi.fn()} onFollowDefault={onDefault} />)
  fireEvent.click(screen.getByRole('button', { name: 'Model' }))
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search models' }), { target: { value: 'model-11' } })
  expect(screen.getByRole('option', { name: 'model-0 · Cloud' })).toBeInTheDocument()
  expect(screen.getByRole('option', { name: 'model-11 · Cloud' })).toBeInTheDocument()
  expect(screen.queryByRole('option', { name: 'model-2 · Cloud' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('option', { name: 'Follow the default model' }))
  expect(onDefault).toHaveBeenCalledOnce()
})

it('does not replace saved settings when catalog entries disappear', () => {
  const settings = { llm: { provider: 'openai', model_name: 'saved:model', reasoning_effort: 'high' },
    permissions: {}, mcp: {}, memory: {}, browser: {}, tools: {}, sandbox: {}, identity: {}, api_keys: {}, speech_to_text: {},
  } as unknown as AgentSettings
  expect(normalizeDraft(settings, { providers: [] }).llm).toMatchObject(settings.llm)
})

it('keeps startup quiet and offers retry without replacing the saved selection', () => {
  const value = { provider: 'openai' as const, model_name: 'saved:model', reasoning_effort: 'medium' as const }
  const onChange = vi.fn()
  const onRetry = vi.fn()
  const { rerender } = render(<ModelPicker value={value} catalog={{ providers: [] }} onChange={onChange} onRetry={onRetry} loading />)
  expect(screen.getByRole('button', { name: 'Model' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Model' })).toHaveTextContent('Loading models…')
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
  expect(screen.queryByText(/saved:model|openai/)).not.toBeInTheDocument()

  rerender(<ModelPicker value={value} catalog={{ providers: [] }} onChange={onChange} onRetry={onRetry} />)
  expect(screen.getByRole('button', { name: 'Model' })).toHaveTextContent('Saved model')
  expect(screen.getByRole('status')).toHaveTextContent('Couldn’t load models.')
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(onRetry).toHaveBeenCalledOnce()
  expect(onChange).not.toHaveBeenCalled()

  const catalog: ModelOptions = { providers: [{
    id: 'openai', label: 'OpenAI API', models: ['saved:model'], labels: { 'saved:model': 'Saved choice' },
  }] }
  rerender(<ModelPicker value={value} catalog={catalog} onChange={onChange} onRetry={onRetry} />)
  expect(screen.getByRole('button', { name: 'Model' })).toHaveTextContent('Saved choice · OpenAI API')
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
})

it('keeps a working model that is no longer offered, with its name and reasoning effort', () => {
  const onChange = vi.fn()
  const catalog: ModelOptions = { providers: [{
    id: 'openai', label: 'OpenAI API', available: true, models: ['gpt-sol-latest'],
    labels: { 'gpt-sol-latest': 'Sol (GPT-6.2)', 'gpt-6.1-sol': 'GPT-6.1 Sol' },
    reasoning_efforts: { 'gpt-sol-latest': ['low', 'high'], 'gpt-6.1-sol': ['low', 'high'] },
  }] }
  render(<ModelPicker value={{ provider: 'openai', model_name: 'gpt-6.1-sol', reasoning_effort: 'high' }} catalog={catalog} onChange={onChange} />)
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Reasoning effort' })).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: 'Model' }))
  expect(screen.getByRole('option', { name: 'GPT-6.1 Sol · OpenAI API · your saved choice' })).toBeInTheDocument()
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('option', { name: 'Sol (GPT-6.2) · OpenAI API' }))
  expect(onChange).toHaveBeenCalledWith({ provider: 'openai', model_name: 'gpt-sol-latest', reasoning_effort: 'high' })
})

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSettings, LocalModelCapabilities, LocalModelDiscovery, LocalModelTest, LocalService, ModelOptions,
} from '../../lib/api/types'
import { LocalModelsCard, type LocalServiceSecrets } from './LocalModelsCard'
import { AUTOMATIC, localServicesProblem, modelOutlook, newLocalService, remoteHost, LOCAL_SERVICE_TYPES } from './localServices'
import { activeKeyProvider, normalizeDraft } from './settingsConfig'

const api = vi.hoisted(() => ({ discoverLocalModels: vi.fn(), testLocalModel: vi.fn() }))
vi.mock('../../lib/api/settings', () => api)

const info = { vision: false, reasoning: false, context_tokens: 32_768, max_context_tokens: 40_960, remote_host: '' }
const discovery: LocalModelDiscovery = {
  ok: true, base_url: 'http://127.0.0.1:11434/v1', on_this_computer: true, server: 'ollama', lists_models: true, error: '', error_code: '',
  models: [
    { ...info, id: 'qwen3:8b', tools: true },
    { ...info, id: 'plain:1b', tools: false },
    { ...info, id: 'big:cloud', tools: true, remote_host: 'https://ollama.com:443' },
  ],
}
const capability: LocalModelCapabilities = {
  tools: true, vision: false, context_tokens: 0, context_known: true, checked: true,
  chosen_mode: 'full', tool_mode: 'full', full_context_tokens: 25_000, essential_context_tokens: 5_300,
}
const passed: LocalModelTest = {
  ok: true, base_url: '', model: { ...info, id: 'm', tools: null }, capabilities: capability,
  tool_check: 'passed', tool_detail: 'It continued.', duration_ms: 1200, error: '', error_code: '',
}
const service = (id: string, fields: Partial<LocalService> = {}): LocalService => ({
  id, name: `Service ${id}`, base_url: 'http://127.0.0.1:11434/v1', models: ['m'], options: {}, ...fields,
})

type Llm = AgentSettings['llm']
let current: Llm
const noSecrets: LocalServiceSecrets = {
  value: () => '', saved: () => false, pendingClear: () => false, show: false,
  onChange: vi.fn(), onClear: vi.fn(), onUndoClear: vi.fn(), onToggle: vi.fn(),
}

function Harness({ initial, saved, catalog, secrets }: {
  initial: Partial<Llm>; saved: LocalService[]; catalog: ModelOptions; secrets: Partial<LocalServiceSecrets>
}) {
  const [llm, setLlm] = useState({ provider: 'openai', model_name: 'gpt', local_services: saved, ...initial } as Llm)
  current = llm
  return <LocalModelsCard llm={llm} savedServices={saved} modelOptions={catalog} secrets={{ ...noSecrets, ...secrets }} onChange={setLlm} />
}
const show = (saved: LocalService[] = [], initial: Partial<Llm> = {}, secrets: Partial<LocalServiceSecrets> = {}, catalog: ModelOptions = { providers: [] }) =>
  render(<Harness initial={initial} saved={saved} catalog={catalog} secrets={secrets} />)
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const choose = (dropdown: string, option: string) => {
  press(dropdown)
  fireEvent.click(screen.getByRole('option', { name: option }))
}
const model = (name = 'm') => within(screen.getByRole('region', { name }))

beforeEach(() => { vi.clearAllMocks() })
afterEach(cleanup)

describe('LocalModelsCard', () => {
  it('adds a service, finds its models, and makes one the default without touching cloud models', async () => {
    api.discoverLocalModels.mockResolvedValue(discovery)
    show([], { custom_models: { openai: ['gpt-extra'] } })
    expect(screen.getByText('Add your first service')).toBeInTheDocument()
    press('Add Ollama')
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus()
    const [{ id }] = current.local_services
    press('Test connection')
    expect(await screen.findByText('Connected to Ollama')).toBeInTheDocument()
    expect(api.discoverLocalModels).toHaveBeenCalledWith(
      { service_id: id, base_url: 'http://127.0.0.1:11434/v1' }, expect.any(AbortSignal),
    )
    expect(screen.getByText('Supports tools · 32,768 tokens loaded')).toBeInTheDocument()
    expect(screen.getByText('No tool support · 32,768 tokens loaded')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add big:cloud' })).not.toBeInTheDocument()

    press('Add qwen3:8b')
    press('Make default: qwen3:8b')
    expect(current).toMatchObject({ provider: `local:${id}`, model_name: 'qwen3:8b', custom_models: { openai: ['gpt-extra'] } })
    expect(current.local_services[0].models).toEqual(['qwen3:8b'])
    expect(model('qwen3:8b').getByText('Works as full tools')).toBeInTheDocument()
    // The default model can't be removed by accident; its options say what to do first.
    expect(screen.queryByRole('button', { name: 'Remove qwen3:8b' })).not.toBeInTheDocument()
    press('Options for qwen3:8b')
    expect(screen.getByText(/choose another default model first/)).toBeInTheDocument()
  })

  it('gives services of the same kind different names and explains a name used twice', () => {
    show()
    press('Add Ollama')
    press('Add Ollama')
    press('Add Other server')
    expect(current.local_services.map((item) => item.name)).toEqual(['Ollama', 'Ollama 2', 'Local server'])
    expect(new Set(current.local_services.map((item) => item.id)).size).toBe(3)
    const address = screen.getByRole('textbox', { name: 'Server address' })
    expect(address).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeDisabled()
    expect(screen.getByText('Enter an address to test it.')).toBeInTheDocument()
    fireEvent.blur(address)
    expect(address).toHaveAccessibleDescription(/Enter the address your server shows/)

    const name = screen.getByRole('textbox', { name: 'Name' })
    fireEvent.change(name, { target: { value: ' ollama ' } })
    expect(name).toHaveAccessibleDescription('Another service has this name. Choose a different one.')
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(localServicesProblem(current.local_services)).toMatch(/its own name/)
    fireEvent.change(name, { target: { value: 'Lab' } })
    expect(localServicesProblem(current.local_services)).toBe('Enter the server address of Lab before saving.')
  })

  it('forgets a result when the address changes and ignores one that arrives late', async () => {
    api.discoverLocalModels.mockResolvedValueOnce({ ...discovery, ok: false, models: [], error: "Can't reach it." })
    show([service('a'), service('b')])
    press('Edit Service a')
    press('Test connection')
    expect(await screen.findByRole('alert')).toHaveTextContent("Can't reach it.")

    let finish: (result: LocalModelDiscovery) => void = () => {}
    let signal: AbortSignal | undefined
    api.discoverLocalModels.mockImplementationOnce((_target, given) => { signal = given; return new Promise((done) => { finish = done }) })
    press('Test connection')
    fireEvent.change(screen.getByRole('textbox', { name: 'Server address' }), { target: { value: '127.0.0.1:1234' } })
    expect(signal?.aborted).toBe(true)
    finish(discovery)
    await Promise.resolve()
    expect(screen.queryByText('Connected to Ollama')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    // Nor does one service's running test reach another service.
    api.discoverLocalModels.mockImplementationOnce((_target, given) => { signal = given; return new Promise((done) => { finish = done }) })
    press('Test connection')
    press('Edit Service b')
    expect(signal?.aborted).toBe(true)
    finish(discovery)
    await Promise.resolve()
    expect(screen.queryByText('Connected to Ollama')).not.toBeInTheDocument()
    expect(current.local_services[1].base_url).toBe('http://127.0.0.1:11434/v1')
  })

  it('accepts a typed model ID and uses unreported tool calls only after the user agrees', async () => {
    api.testLocalModel.mockResolvedValue(passed)
    show([service('a', { models: [] })])
    press('Edit Service a')
    fireEvent.change(screen.getByRole('textbox', { name: 'Add a model by ID' }), { target: { value: ' ../models/my, model.gguf ' } })
    press('Add this model ID')
    const name = '../models/my, model.gguf'
    expect(current.local_services[0].models).toEqual([name])
    expect(model(name).getByText('Not tested')).toBeInTheDocument()
    press(`Test ${name}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Use its tool calls' }))
    expect(current.local_services[0].options[name]).toEqual({ ...AUTOMATIC, tools: 'on' })
    expect(model(name).getByText('Works as full tools')).toBeInTheDocument()
  })

  it('saves the tool mode per model and recalculates what fits', async () => {
    api.testLocalModel.mockResolvedValue({ ...passed, model: { ...info, id: 'm', tools: true, context_tokens: 16_384 } })
    show([service('a', { models: ['m', 'other'] })])
    press('Edit Service a')
    press('Test m')
    expect(await screen.findByText(/16,384 tokens of context is too small for Full tools, which needs about 25,600/)).toBeInTheDocument()
    expect(model().getByText('Works as chat only')).toBeInTheDocument()
    press('Use Essential tools')
    expect(model().getByText('Works as essential tools')).toBeInTheDocument()
    expect(current.local_services[0].options).toEqual({ m: { ...AUTOMATIC, tool_mode: 'essential' } })

    press('Options for m')
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Context size for m' }), { target: { value: '4096' } })
    expect(screen.getByText(/4,096 tokens of context is too small for Essential tools, which needs about 6,144/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Use Essential tools' })).not.toBeInTheDocument()
    choose('Tools for m', 'Chat only')
    expect(model().getByText('Works as chat only')).toBeInTheDocument()
    expect(model().queryByText(/too small/)).not.toBeInTheDocument()
  })

  it('uses what chats learned about the saved service, but not for an address that was just typed', () => {
    const catalog: ModelOptions = { providers: [
      { id: 'local:a', label: 'Service a', models: ['m'], capabilities: { m: { ...capability, context_tokens: 32_768 } } },
    ] }
    show([service('a')], {}, {}, catalog)
    press('Edit Service a')
    expect(model().getByText('Works as full tools')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: 'Server address' }), { target: { value: '127.0.0.1:9' } })
    expect(model().getByText('Not tested')).toBeInTheDocument()
  })

  it('removes a saved service only when settings are saved, and can undo it', () => {
    const first = service('a', { options: { m: { ...AUTOMATIC, tool_mode: 'essential' } } })
    show([first, service('b')], { provider: 'local:a', model_name: 'm' })
    press('Edit Service a')
    press('Remove service Service a')
    expect(current.local_services.map((item) => item.id)).toEqual(['b'])
    expect(screen.getByText(/Removed when you save, with its saved key/)).toBeInTheDocument()
    expect(screen.getByText(/Your default model, m, is in this service/)).toBeInTheDocument()
    expect(current.provider).toBe('local:a')
    const undo = screen.getByRole('button', { name: 'Undo removing Service a' })
    expect(undo).toHaveFocus()
    fireEvent.click(undo)
    expect(current.local_services[0]).toEqual(first)
    expect(screen.queryByText(/Removed when you save/)).not.toBeInTheDocument()
  })

  it('offers chat only when a model fails its tool call', async () => {
    api.testLocalModel.mockResolvedValue({ ...passed, tool_check: 'failed' as const, tool_detail: 'No call.' })
    show([service('a')])
    press('Edit Service a')
    press('Test m')
    fireEvent.click(await screen.findByRole('button', { name: 'Use for chat only' }))
    expect(current.local_services[0].options.m.tool_mode).toBe('chat')
    expect(screen.queryByRole('button', { name: 'Use for chat only' })).not.toBeInTheDocument()
  })

  it.each([
    [{ ...passed, tool_check: 'failed' as const, tool_detail: 'No call.' }, /its tool call did not work. No call./],
    [{ ...passed, tool_check: 'skipped' as const }, /Its tool calls were not tested/],
    [{ ...passed, ok: false, model: null, error: 'The server does not have m.' }, /does not have m/],
  ])('explains a model test result', async (result, expected) => {
    api.testLocalModel.mockResolvedValue(result)
    show([service('a')])
    press('Edit Service a')
    press('Test m')
    expect(await screen.findByText(expected)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Use its tool calls' })).not.toBeInTheDocument()
  })

  it('warns before sending chats or a saved key to another computer', () => {
    show([service('a')], {}, { saved: (id) => id === 'a' })
    press('Edit Service a')
    fireEvent.change(screen.getByRole('textbox', { name: 'Server address' }), { target: { value: '192.168.1.5:11434' } })
    expect(screen.getByText(/192.168.1.5 is not this computer/)).toBeInTheDocument()
    expect(screen.getByText(/this service’s key is sent to the new address/)).toBeInTheDocument()
  })

  it('tests an edited key for its own service and stops a test on request', async () => {
    let signal: AbortSignal | undefined
    api.testLocalModel.mockImplementation((_body, given) => { signal = given; return new Promise(() => {}) })
    show([service('a'), service('b')], {}, { value: (id) => id === 'local:b' ? 'typed-key' : '' })
    press('Edit Service b')
    press('Test m')
    expect(api.testLocalModel.mock.calls[0][0]).toMatchObject({ service_id: 'b', api_key: 'typed-key', model: 'm' })
    press('Cancel test')
    await waitFor(() => expect(signal?.aborted).toBe(true))
    expect(screen.getByRole('button', { name: 'Test m' })).toBeEnabled()
    press('Edit Service a')
    press('Test m')
    expect(api.testLocalModel.mock.calls[1][0]).not.toHaveProperty('api_key')
  })
})

it.each([
  // Neither the server nor the user gives a size, so the backend assumes the smallest one.
  [{}, { tools: true, context_tokens: null }, { mode: 'chat', reason: 'too_small', contextAssumed: true, context: 4_096 }],
  // A typed size cannot enlarge what the server has loaded.
  [{ context_tokens: 100_000 }, { tools: true, context_tokens: 8_000 }, { mode: 'chat', reason: 'too_small', context: 8_000 }],
  [{ tool_mode: 'essential' as const }, { tools: true, context_tokens: 8_192 }, { mode: 'essential', reason: '' }],
  [{ tool_mode: 'essential' as const }, { tools: false, context_tokens: 8_192 }, { mode: 'chat', reason: 'no_tools' }],
  [{ tools: 'on' as const, context_tokens: 40_000 }, null, { mode: 'full', reason: '' }],
  [{}, null, { mode: null }],
])('predicts the mode chats will use from %o', (options, report, expected) => {
  expect(modelOutlook({ ...AUTOMATIC, ...options }, report && { ...info, id: 'm', ...report }, null)).toMatchObject(expected)
})

it('gives every service a new permanent ID that the backend and vault accept', () => {
  const ids = Array.from({ length: 50 }, () => newLocalService(LOCAL_SERVICE_TYPES[0], []).id)
  expect(new Set(ids).size).toBe(50)
  for (const id of ids) expect(id).toMatch(/^[a-z0-9]{1,32}$/)
})

it('recognises this computer and nothing that only looks like it', () => {
  for (const address of ['', 'localhost:1234', 'http://127.0.0.1/v1', '127.9.9.9', '[::1]:80', '0.0.0.0:1']) expect(remoteHost(address)).toBe('')
  expect(remoteHost('https://localhost.example.com')).toBe('localhost.example.com')
  expect(remoteHost('127.0.0.1.evil.test')).toBe('127.0.0.1.evil.test')
})

it('keeps automatic cloud features off with a local chat model', () => {
  const keys = { openai: true, gemini: true }
  expect(activeKeyProvider('auto', keys, 'local:a1')).toBe('')
  expect(activeKeyProvider('openai', keys, 'local:a1')).toBe('openai')
})

it('keeps local services through draft normalization', () => {
  const llm = { provider: 'local:a', model_name: 'm', local_services: [service('a', { options: { m: { ...AUTOMATIC, tool_mode: 'essential' } } })] }
  const normalized = normalizeDraft({ llm, mcp: {}, permissions: { mode: 'default' } } as unknown as AgentSettings)
  expect(normalized.llm).toMatchObject(llm)
})
